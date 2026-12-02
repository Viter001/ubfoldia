import type { Project } from '../core/project';
import type { StudioBridge } from '../shared/studio';

export type {
  CleanupAssetsPreview,
  CleanupAssetsResult,
  ImportFolderResultValue,
  ImportResultValue,
  NewProjectInput,
  RecentProject,
  RecentProjectsResult,
  State,
  StudioAction,
  StudioPayload,
  StudioResult,
  StudioValue,
} from '../shared/studio';

declare global {
  interface Window {
    studio: StudioBridge;
  }
}

/**
 * Media URL for one project asset. A published/updated asset bumps
 * `contentVersion`, so the query suffix is a new URL and every <img>, fetch and
 * Audio in the workbench re-reads the replaced file instead of a cached copy.
 */
export const assetURL = (p: Project, id: string) => {
  const version = p.assets.find((asset) => asset.id === id)?.contentVersion;
  return `book-asset://${p.id}/${id}${version === undefined ? '' : '?v=' + version}`;
};
