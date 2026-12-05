import type { AudioCue } from '../core/project';
import { MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB } from '../core/audio-effects';

/** Minimal shape shared by the audio-view page and cue nodes. */
export type AudioFlowNodeShape = {
  id: string;
  position: { x: number; y: number };
  width?: number;
  measured?: { width?: number; height?: number };
  dragging?: boolean;
  resizing?: boolean;
};

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** Clamps the numeric cue fields to the strict project schema ranges. */
export function clampAudioCuePatch(patch: Partial<AudioCue>): Partial<AudioCue> {
  const next: Partial<AudioCue> = { ...patch };
  if (next.x !== undefined) next.x = finite(next.x);
  if (next.y !== undefined) next.y = finite(next.y);
  if (next.width !== undefined) next.width = clamp(finite(next.width, 320), 180, 2400);
  if (next.volumeDb !== undefined)
    next.volumeDb = clamp(finite(next.volumeDb), MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB);
  if (next.fadeIn !== undefined) next.fadeIn = clamp(finite(next.fadeIn, 0.4), 0, 15);
  if (next.fadeOut !== undefined) next.fadeOut = clamp(finite(next.fadeOut, 0.6), 0, 15);
  if (next.crossfade !== undefined) next.crossfade = clamp(finite(next.crossfade, 0.8), 0, 15);
  return next;
}

/** Center point the flow should focus for one cue card. */
export function audioCueCenter(
  cue: Pick<AudioCue, 'x' | 'y' | 'width'>,
  measuredWidth?: number,
): { x: number; y: number } {
  const width = measuredWidth && measuredWidth > 0 ? measuredWidth : cue.width;
  return { x: finite(cue.x) + width / 2, y: finite(cue.y) + 40 };
}

/**
 * Rebuilds the node list from the latest project snapshot without throwing away
 * React Flow's measured size or fighting an in-flight drag/resize gesture. Page
 * nodes are not draggable, so their positions always follow the project.
 */
export function mergeAudioFlowNodes<T extends AudioFlowNodeShape>(
  current: readonly T[],
  initial: readonly T[],
): T[] {
  const previous = new Map(current.map((node) => [node.id, node]));
  return initial.map((next) => {
    const old = previous.get(next.id);
    if (!old) return next;
    const keepFrame = old.dragging === true || old.resizing === true;
    return {
      ...old,
      ...next,
      position: keepFrame ? old.position : next.position,
      width: keepFrame && old.width !== undefined ? old.width : next.width,
      measured: old.measured ?? next.measured,
    } as T;
  });
}
