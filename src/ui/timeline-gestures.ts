import type { Page } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/project';
import {
  audioTrackGap,
  layerClipEnd,
  MIN_CLIP_SECONDS,
  trackGap,
  type ClipRef,
} from '../core/timeline-model';
import { MIN_AUDIO_SPLIT_SECONDS } from '../core/audio-effects';
import { snapEdges } from './timeline-snap';
import { clamp } from './timeline-scale';

export type TrackFamily = 'object' | 'audio';
export type TimelineSelection =
  | { kind: 'layer'; id: string }
  | { kind: 'audio'; id: string }
  | null;
export type GestureMode = 'move' | 'trim-start' | 'trim-end';

export type Draft = {
  kind: 'layer' | 'audio';
  id: string;
  trackId: string;
  start: number;
  end: number;
  offset?: number;
};

export type Gesture = {
  refs: ClipRef[];
  kind: 'layer' | 'audio';
  id: string;
  mode: GestureMode;
  startX: number;
  startY: number;
  pps: number;
  originalStart: number;
  originalEnd: number;
  originalTrackId: string;
  offset: number;
  loop: boolean;
  assetDuration: number;
  openEnded: boolean;
  moved: boolean;
  preview: Draft;
};

export { isShortcutInput as isTyping } from './shortcuts';

export function collectSnapCandidates(
  page: Page,
  time: number,
  duration: number,
  excludeId: string,
) {
  // Edges snap to clip borders, the playhead and page markers alike.
  const candidates = [time, ...page.markers.map((marker) => marker.at)];
  for (const layer of page.layers) {
    if (layer.id === excludeId) continue;
    candidates.push(layer.appearAt, layerClipEnd(page, layer, duration));
  }
  for (const clip of page.audioClips) {
    if (clip.id === excludeId) continue;
    candidates.push(clip.startAt, clip.startAt + clip.duration);
  }
  return candidates;
}

export function computeClipGesturePreview({
  page,
  duration,
  time,
  snapEnabled,
  cssPx,
  gesture,
  clientX,
  hoveredTrackId,
}: {
  page: Page;
  duration: number;
  time: number;
  snapEnabled: boolean;
  cssPx: number;
  gesture: Gesture;
  clientX: number;
  hoveredTrackId: string | null;
}): { preview: Draft; guide: number | null } | null {
  const delta = (clientX - gesture.startX) / gesture.pps;
  let guide: number | null = null;
  const snap = (
    start: number,
    end: number,
    minimum: number,
    maximum: number,
    mode: GestureMode,
  ) => {
    if (!snapEnabled) return { start, end };
    const snapped = snapEdges({
      start,
      end,
      minimum,
      maximum,
      mode,
      candidates: collectSnapCandidates(page, time, duration, gesture.id),
      threshold: 8 / cssPx,
    });
    guide = snapped.guide;
    return { start: snapped.start, end: snapped.end };
  };

  if (gesture.kind === 'layer') {
    const layer = page.layers.find((item) => item.id === gesture.id);
    if (!layer) return null;
    if (gesture.mode === 'move') {
      let trackId = gesture.originalTrackId;
      if (hoveredTrackId && !page.objectTracks.find((track) => track.id === hoveredTrackId)?.locked)
        trackId = hoveredTrackId;
      let gap = trackGap(
        page,
        trackId,
        gesture.id,
        gesture.originalStart,
        gesture.originalEnd,
        duration,
      );
      if (!gap) {
        trackId = gesture.originalTrackId;
        gap = trackGap(
          page,
          trackId,
          gesture.id,
          gesture.originalStart,
          gesture.originalEnd,
          duration,
        );
      }
      if (!gap) gap = { start: 0, end: Number.POSITIVE_INFINITY };
      const length = gesture.originalEnd - gesture.originalStart;
      const maxStart = gesture.openEnded
        ? Math.min(gap.end, duration) - MIN_CLIP_SECONDS
        : Math.min(gap.end, PAGE_TIME_LIMIT) - length;
      let start = clamp(gesture.originalStart + delta, gap.start, Math.max(gap.start, maxStart));
      let end = gesture.openEnded ? duration : start + length;
      const snapped = snap(start, end, gap.start, maxStart, 'move');
      start = clamp(snapped.start, gap.start, Math.max(gap.start, maxStart));
      end = gesture.openEnded ? duration : start + length;
      return { preview: { kind: 'layer', id: gesture.id, trackId, start, end }, guide };
    }
    const gap = trackGap(
      page,
      gesture.originalTrackId,
      gesture.id,
      gesture.originalStart,
      gesture.originalEnd,
      duration,
    ) ?? { start: 0, end: Number.POSITIVE_INFINITY };
    if (gesture.mode === 'trim-start') {
      const start = snap(
        clamp(gesture.originalStart + delta, gap.start, gesture.originalEnd - MIN_CLIP_SECONDS),
        gesture.originalEnd,
        gap.start,
        gesture.originalEnd - MIN_CLIP_SECONDS,
        'trim-start',
      ).start;
      return {
        preview: {
          kind: 'layer',
          id: gesture.id,
          trackId: gesture.originalTrackId,
          start,
          end: gesture.originalEnd,
        },
        guide,
      };
    }
    const end = snap(
      gesture.originalStart,
      clamp(
        gesture.originalEnd + delta,
        gesture.originalStart + MIN_CLIP_SECONDS,
        Math.min(gap.end, PAGE_TIME_LIMIT),
      ),
      gesture.originalStart + MIN_CLIP_SECONDS,
      Math.min(gap.end, PAGE_TIME_LIMIT),
      'trim-end',
    ).end;
    return {
      preview: {
        kind: 'layer',
        id: gesture.id,
        trackId: gesture.originalTrackId,
        start: gesture.originalStart,
        end,
      },
      guide,
    };
  }

  const clip = page.audioClips.find((item) => item.id === gesture.id);
  if (!clip) return null;
  if (gesture.mode === 'move') {
    let trackId = gesture.originalTrackId;
    if (hoveredTrackId) trackId = hoveredTrackId;
    let gap = audioTrackGap(page, trackId, gesture.id, gesture.originalStart, gesture.originalEnd);
    if (!gap) {
      trackId = gesture.originalTrackId;
      gap = audioTrackGap(page, trackId, gesture.id, gesture.originalStart, gesture.originalEnd);
    }
    if (!gap) gap = { start: 0, end: Number.POSITIVE_INFINITY };
    const length = gesture.originalEnd - gesture.originalStart;
    const maxStart = Math.max(gap.start, Math.min(gap.end, PAGE_TIME_LIMIT) - length);
    let start = clamp(gesture.originalStart + delta, gap.start, maxStart);
    const snapped = snap(
      start,
      start + length,
      gap.start,
      Math.min(gap.end, PAGE_TIME_LIMIT) - length,
      'move',
    );
    start = clamp(snapped.start, gap.start, maxStart);
    return {
      preview: {
        kind: 'audio',
        id: gesture.id,
        trackId,
        start,
        end: start + length,
        offset: gesture.offset,
      },
      guide,
    };
  }
  const gap = audioTrackGap(
    page,
    gesture.originalTrackId,
    gesture.id,
    gesture.originalStart,
    gesture.originalEnd,
  ) ?? { start: 0, end: Number.POSITIVE_INFINITY };
  if (gesture.mode === 'trim-start') {
    const sourceFloor = gesture.loop
      ? gap.start
      : Math.max(gap.start, gesture.originalStart - gesture.offset);
    const snappedStart = snap(
      clamp(
        gesture.originalStart + delta,
        sourceFloor,
        gesture.originalEnd - MIN_AUDIO_SPLIT_SECONDS,
      ),
      gesture.originalEnd,
      sourceFloor,
      gesture.originalEnd - MIN_AUDIO_SPLIT_SECONDS,
      'trim-start',
    ).start;
    const offset = Math.max(0, gesture.offset + (snappedStart - gesture.originalStart));
    return {
      preview: {
        kind: 'audio',
        id: gesture.id,
        trackId: gesture.originalTrackId,
        start: snappedStart,
        end: gesture.originalEnd,
        offset,
      },
      guide,
    };
  }
  let maxEnd = Math.min(gap.end, PAGE_TIME_LIMIT);
  if (!gesture.loop && gesture.assetDuration > 0)
    maxEnd = Math.min(maxEnd, gesture.originalStart + gesture.assetDuration - gesture.offset);
  const clampedMaxEnd = Math.max(gesture.originalStart + MIN_AUDIO_SPLIT_SECONDS, maxEnd);
  const end = snap(
    gesture.originalStart,
    clamp(
      gesture.originalEnd + delta,
      gesture.originalStart + MIN_AUDIO_SPLIT_SECONDS,
      clampedMaxEnd,
    ),
    gesture.originalStart + MIN_AUDIO_SPLIT_SECONDS,
    clampedMaxEnd,
    'trim-end',
  ).end;
  return {
    preview: {
      kind: 'audio',
      id: gesture.id,
      trackId: gesture.originalTrackId,
      start: gesture.originalStart,
      end,
      offset: gesture.offset,
    },
    guide,
  };
}
