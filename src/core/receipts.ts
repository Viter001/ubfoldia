export const MAX_RECEIPTS = 500;

export type ReceiptEntry<T> = {
  signature: string;
  expectedRevision: number;
  result: T;
};

/**
 * Bounded idempotency receipt cache.
 *
 * When capacity is reached, entries from older revisions (`expectedRevision <
 * currentRevision`) are evicted first: because revisions strictly increase on
 * every mutation, undo, and redo, any late retry against an evicted older
 * revision is guaranteed to fail with REVISION_CONFLICT rather than re-running
 * an already applied or undone operation. Current-revision entries (such as
 * `project_save`, which does not advance revision) stay protected until older
 * entries are gone, falling back to oldest-first eviction only if all entries
 * share the active revision.
 */
export class BoundedReceiptStore<T> {
  private readonly entries = new Map<string, ReceiptEntry<T>>();

  constructor(private readonly limit = MAX_RECEIPTS) {
    if (!Number.isInteger(limit) || limit < 1) throw Error('INVALID_RECEIPT_LIMIT');
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): ReceiptEntry<T> | undefined {
    return this.entries.get(key);
  }

  set(key: string, entry: ReceiptEntry<T>, currentRevision: number): void {
    if (!this.entries.has(key) && this.entries.size >= this.limit) {
      let evictedKey: string | undefined;
      for (const [candidateKey, candidate] of this.entries) {
        if (candidate.expectedRevision < currentRevision) {
          evictedKey = candidateKey;
          break;
        }
      }
      if (evictedKey === undefined) evictedKey = this.entries.keys().next().value;
      if (evictedKey !== undefined) this.entries.delete(evictedKey);
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  clear(): void {
    this.entries.clear();
  }
}
