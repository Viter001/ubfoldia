/** Where a dragged clip edge is allowed to land. */
export type SnapMode = 'move' | 'trim-start' | 'trim-end';

export type SnapEdgeInput = {
  start: number;
  end: number;
  /** Allowed range of the moving edge (seconds). */
  minimum: number;
  maximum: number;
  mode: SnapMode;
  /** Edges to snap onto: clips, the playhead and page markers. */
  candidates: readonly number[];
  /** Snap distance in seconds (8 px converted with the current zoom). */
  threshold: number;
};

export type SnapEdgeResult = {
  start: number;
  end: number;
  /** The edge the result snapped onto, for the alignment line. */
  guide: number | null;
};

/**
 * Snap a clip edge onto the closest candidate. A moved clip keeps its length, so
 * its end range is the start range shifted by the clip length; a trim only moves
 * the edge under the pointer.
 */
export function snapEdges(input: SnapEdgeInput): SnapEdgeResult {
  const { start, end, minimum, maximum, mode, candidates, threshold } = input;
  const length = end - start;
  // Bounds describe the edge this gesture moves: start for move/left trim, end
  // for a right trim.
  const startMin = mode === 'trim-end' ? minimum - length : minimum;
  const startMax = mode === 'trim-end' ? maximum - length : maximum;
  const endMin = mode === 'trim-end' ? minimum : minimum + length;
  const endMax = mode === 'trim-end' ? maximum : maximum + length;
  let bestStart = start;
  let bestEnd = end;
  let closest = threshold;
  let guide: number | null = null;
  if (mode !== 'trim-end') {
    for (const point of candidates) {
      if (!Number.isFinite(point)) continue;
      if (point < startMin - 1e-6 || point > startMax + 1e-6) continue;
      const distance = Math.abs(point - start);
      if (distance < closest) {
        closest = distance;
        bestStart = point;
        guide = point;
      }
    }
  }
  if (mode !== 'trim-start') {
    for (const point of candidates) {
      if (!Number.isFinite(point)) continue;
      if (point < endMin - 1e-6 || point > endMax + 1e-6) continue;
      const distance = Math.abs(point - end);
      if (distance < closest) {
        closest = distance;
        bestEnd = point;
        guide = point;
      }
    }
  }
  return { start: bestStart, end: bestEnd, guide };
}
