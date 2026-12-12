import { useState, useSyncExternalStore } from 'react';
import type { StudioDraft } from '../core/studio-model';
import { referencedAssetIdsInStudioDocs } from '../core/studio-model';

/** Drafts are immutable: unchanged layers and encoded pixel planes are shared by reference. */
export class StudioHistory {
  private past: StudioDraft[] = [];
  private future: StudioDraft[] = [];
  private current: StudioDraft | null = null;
  private saved: StudioDraft | null = null;
  private listeners = new Set<() => void>();
  private revision = 0;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.revision;
  private notify() {
    this.revision++;
    for (const listener of this.listeners) listener();
  }
  get draft() {
    return this.current;
  }
  referencedAssets(): string[] {
    const drafts = [...this.past, ...this.future];
    if (this.current) drafts.push(this.current);
    return [...referencedAssetIdsInStudioDocs(drafts.map((draft) => draft.doc))];
  }
  get dirty() {
    return this.current !== this.saved;
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  open(draft: StudioDraft | null, saved: boolean) {
    this.current = draft;
    this.saved = saved ? draft : null;
    this.past = [];
    this.future = [];
    this.notify();
  }
  edit(next: StudioDraft) {
    if (!this.current || this.current === next || this.current.doc.id !== next.doc.id) return;
    this.past.push(this.current);
    if (this.past.length > 50) this.past.shift();
    this.future = [];
    this.current = next;
    this.notify();
  }
  undo() {
    const prev = this.past.pop();
    if (prev && this.current) {
      this.future.push(this.current);
      this.current = prev;
      this.notify();
    }
  }
  redo() {
    const next = this.future.pop();
    if (next && this.current) {
      this.past.push(this.current);
      this.current = next;
      this.notify();
    }
  }
  markSaved(saved: StudioDraft) {
    if (this.current?.doc.id === saved.doc.id) {
      this.saved = saved;
      this.notify();
    }
  }
  published(next: StudioDraft) {
    if (this.current?.doc.id !== next.doc.id) return;
    // A link describes a published asset, independently of the editor's undo cursor.
    const link = (draft: StudioDraft) => ({
      ...draft,
      doc: { ...draft.doc, linkedAssetId: next.doc.linkedAssetId },
    });
    this.past = this.past.map(link);
    this.future = this.future.map(link);
    this.current = next;
    this.saved = next;
    this.notify();
  }
}

export function useStudioHistory() {
  const [history] = useState(() => new StudioHistory());
  useSyncExternalStore(history.subscribe, history.snapshot, history.snapshot);
  return history;
}
