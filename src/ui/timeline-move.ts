/**
 * One uniform shift for a multi-clip move. The shift is clamped once against the
 * outermost members so a group never loses its internal spacing at 0 s or at the
 * page end (the model rejects inconsistent group moves).
 */
export function uniformShift(starts: readonly number[], requested: number, limit: number): number {
  if (!starts.length) return requested;
  const first = Math.min(...starts);
  const last = Math.max(...starts);
  const lower = -first;
  const upper = Math.max(lower, limit - last);
  return Math.min(upper, Math.max(lower, requested));
}
