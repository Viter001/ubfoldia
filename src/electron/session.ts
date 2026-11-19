import { CommandService, type Project } from '../core/project';
import { checkedAssetPath, loadProject, saveProject } from './storage';
import type { State } from '../shared/studio';

/** Disk boundary used by ProjectSession; injectable for focused tests. */
export type ProjectStorage = {
  loadProject: (root: string) => Promise<Project>;
  saveProject: (root: string, project: Project) => Promise<void>;
  checkedAssetPath: (root: string, path: string) => Promise<string>;
};

const defaultStorage: ProjectStorage = { loadProject, saveProject, checkedAssetPath };

/** Revision is presentation metadata; switching projects or reloading must not look dirty. */
function baseline(project: Project) {
  return JSON.stringify({ ...project, revision: 0 });
}

/**
 * Owns the open project, its root, save baseline and project-scoped
 * authorizations. A failed open never replaces the current project.
 */
export class ProjectSession {
  private service: CommandService | null = null;
  private root = '';
  private saved = '';
  private roots: string[] = [];
  readonly media = new Map<string, string>();
  private readonly checkedMedia = new Map<string, { path: string; missing: boolean }>();

  constructor(private readonly storage: ProjectStorage = defaultStorage) {}

  get project(): Project | null {
    return this.service?.version ?? null;
  }

  get projectRoot() {
    return this.root;
  }

  get approvedRoots(): readonly string[] {
    return this.roots;
  }

  active(): CommandService {
    if (!this.service) throw Error('NO_PROJECT：请先打开工程');
    return this.service;
  }

  dirty() {
    return !!this.service && baseline(this.service.version) !== this.saved;
  }

  /** Load first, commit after validation succeeds, so a bad project leaves the old one intact. */
  async open(root: string): Promise<Project> {
    const project = await this.storage.loadProject(root);
    const service = new CommandService(project);
    this.service = service;
    this.root = root;
    this.saved = baseline(service.version);
    this.roots = [];
    this.media.clear();
    this.checkedMedia.clear();
    return service.version;
  }

  /** Persist a new project then adopt it through the same validated open path. */
  async create(root: string, project: Project): Promise<Project> {
    await this.storage.saveProject(root, project);
    return this.open(root);
  }

  async save(): Promise<void> {
    const service = this.active();
    await this.storage.saveProject(this.root, service.version);
    this.saved = baseline(service.version);
  }

  approveRoot(root: string) {
    if (!this.roots.includes(root)) this.roots.push(root);
  }

  clearApprovedRoots() {
    this.roots = [];
  }

  async mediaPath(key: string): Promise<string | null> {
    const path = this.media.get(key);
    if (!path) return null;
    try {
      return await this.storage.checkedAssetPath(this.root, path);
    } catch {
      if (this.media.get(key) === path) {
        this.media.delete(key);
        this.checkedMedia.set(key, { path, missing: true });
      }
      return null;
    }
  }

  /** Refresh the media path cache and report assets whose files cannot be read. */
  async state(refreshMedia = true): Promise<State> {
    const missing: string[] = [];
    if (this.service) {
      const project = this.service.version;
      for (const asset of project.assets) {
        const key = `${project.id}/${asset.id}`;
        const cached = this.checkedMedia.get(key);
        if (!refreshMedia && cached?.path === asset.path) {
          if (cached.missing) missing.push(asset.id);
          continue;
        }
        try {
          await this.storage.checkedAssetPath(this.root, asset.path);
          this.media.set(key, asset.path);
          this.checkedMedia.set(key, { path: asset.path, missing: false });
        } catch {
          this.media.delete(key);
          this.checkedMedia.set(key, { path: asset.path, missing: true });
          missing.push(asset.id);
        }
      }
      return {
        project: this.service.snapshot(),
        root: this.root,
        dirty: this.dirty(),
        canUndo: this.service.canUndo,
        canRedo: this.service.canRedo,
        missing,
        approvedRoots: [...this.roots],
      };
    }
    return {
      project: null,
      root: this.root,
      dirty: false,
      canUndo: false,
      canRedo: false,
      missing,
      approvedRoots: [...this.roots],
    };
  }
}
