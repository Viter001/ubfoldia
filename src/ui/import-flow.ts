import type { ImportProgress, ImportSource } from '../shared/studio';

/** Renderer view of one shared import run across both entry points. */
export type ImportView = {
  busy: boolean;
  source: ImportSource | null;
  phase: 'picking' | 'scanning' | 'importing';
  completed: number;
  total: number;
  scanned: number;
  skipped: number;
  current: string;
};

const idleView: ImportView = {
  busy: false,
  source: null,
  phase: 'picking',
  completed: 0,
  total: 0,
  scanned: 0,
  skipped: 0,
  current: '',
};

/**
 * One synchronous lock for "导入素材" and "导入文件夹". The lock is taken
 * before the native picker opens, so repeat clicks cannot queue more dialogs,
 * and it is released by the caller's finally block after cancel, failure or
 * success. Progress from the main process only updates an active run.
 */
export class ImportController {
  private view: ImportView = idleView;
  private active = false;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ImportView => this.view;

  /** Returns the new run, or null when either entry point is already busy. */
  begin(source: ImportSource): ImportView | null {
    if (this.active) return null;
    this.active = true;
    this.view = {
      ...idleView,
      busy: true,
      source,
    };
    this.emit();
    return this.view;
  }

  progress(progress: ImportProgress): void {
    if (!this.active || progress.source !== this.view.source) return;
    this.view = {
      busy: true,
      source: progress.source,
      phase: progress.phase,
      completed: progress.completed,
      total: progress.total,
      // The final scan event already carries the totals; importing events may
      // omit them, so keep the last known values instead of resetting to zero.
      scanned: progress.scanned ?? this.view.scanned,
      skipped: progress.skipped ?? this.view.skipped,
      current: progress.current ?? '',
    };
    this.emit();
  }

  /** Releases the shared lock after cancel, failure or success. */
  settle(): void {
    if (!this.active) return;
    this.active = false;
    this.view = idleView;
    this.emit();
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

export function importProgressLabel(view: ImportView): string {
  if (!view.busy) return '';
  if (view.phase === 'picking')
    return view.source === 'folder' ? '正在等待选择素材文件夹…' : '正在等待选择素材文件…';
  if (view.phase === 'scanning') {
    const skipped = view.skipped ? `，跳过 ${view.skipped} 项` : '';
    return `正在扫描文件夹… 已发现 ${view.scanned} 个素材${skipped}`;
  }
  if (!view.total) return '正在导入素材…';
  return `正在导入 ${view.completed}/${view.total} 个素材`;
}

/** Percentage for determinate imports; null while picking or scanning. */
export function importProgressPercent(view: ImportView): number | null {
  if (view.phase !== 'importing' || view.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((view.completed / view.total) * 100)));
}
