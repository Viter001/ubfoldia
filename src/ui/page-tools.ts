/**
 * Page-editing tool ids shared by the tool panel, canvas and timeline (M1.2).
 *
 * The value is session state only: it never enters the project file, the undo
 * stack or the dirty flag. PageWorkspace owns the single copy and passes it to
 * every surface, including the detached timeline portal.
 */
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
  | 'text';

/** Stable display/registration order used by the tool panel and shortcuts. */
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
];

/** Narrows persisted or incoming values without trusting the caller. */
export function isPageTool(value: unknown): value is PageTool {
  return typeof value === 'string' && (PAGE_TOOL_IDS as readonly string[]).includes(value);
}
