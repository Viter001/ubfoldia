import type { AudioClip, AudioTrack, Layer, ObjectTrack, Page } from './project';
import type { ClipRef, TimeRange } from './timeline-model';
import {
  PAGE_TIME_LIMIT,
  TIME_EPSILON,
  audioClipRange,
  clipGroupId,
  clipRange,
  clipRefKey,
  clipStart,
  clipTrack,
  findClip,
  groupMembers,
  layerClipRange,
  pageExtent,
  roundMilliseconds,
} from './timeline-model';

/** Serializable copy of one selected layer, detached from ids and live timing. */
export type ClipboardLayer = Omit<Layer, 'id' | 'trackId' | 'appearAt' | 'groupId'>;
/** Serializable copy of one selected audio clip, detached from ids and live timing. */
export type ClipboardAudio = Omit<AudioClip, 'id' | 'trackId' | 'startAt' | 'groupId'>;

export type ClipboardEntry =
  | {
      kind: 'layer';
      trackId: string;
      /** Start offset from the earliest selected clip, gaps included. */
      offset: number;
      /** Source group id when at least two selected members share it. */
      groupKey: string | null;
      layer: ClipboardLayer;
    }
  | {
      kind: 'audio';
      trackId: string;
      offset: number;
      groupKey: string | null;
      /** Page time the copied clip started at; keyframes are stored as page
       * times and must shift by the paste delta. Optional for legacy payloads. */
      sourceStartAt?: number;
      audio: ClipboardAudio;
    };

/**
 * In-memory clipboard payload kept by the timeline UI. Copying never mutates the
 * project; pasting sends this payload back through the clips.paste command.
 */
export type TimelineClipboard = {
  projectId: string;
  pageId: string;
  /** Earliest start to latest end; a pasted selection reserves this footprint. */
  span: number;
  entries: ClipboardEntry[];
};

export type PasteRefusal =
  | 'CLIPBOARD_EMPTY'
  | 'PAGE_MISMATCH'
  | 'INVALID_TRACK'
  | 'LOCKED_TRACK'
  | 'LOCKED_LAYER'
  | 'CLIP_OVERLAP'
  | 'TIME_LIMIT';

export type PasteMove = { kind: 'layer' | 'audio'; id: string; start: number };

export type PasteSlot =
  | { kind: 'layer'; trackId: string; startAt: number; layer: ClipboardLayer }
  | {
      kind: 'audio';
      trackId: string;
      startAt: number;
      /** Original page time of the copied clip (see ClipboardEntry). */
      sourceStartAt?: number;
      audio: ClipboardAudio;
    };

export type ClipboardPastePlan =
  | {
      ok: true;
      /** Uniform shift applied to every existing clip the paste pushes back. */
      delta: number;
      moves: PasteMove[];
      clips: PasteSlot[];
      groups: Array<{ key: string; indexes: number[] }>;
    }
  | { ok: false; reason: PasteRefusal; trackId?: string; trackName?: string };

function refuse(
  reason: PasteRefusal,
  track?: ObjectTrack | AudioTrack,
  trackId?: string,
): ClipboardPastePlan {
  if (track) return { ok: false, reason, trackId: track.id, trackName: track.name };
  return trackId ? { ok: false, reason, trackId } : { ok: false, reason };
}

/** Message the command layer and UI can show verbatim. */
export function pasteRefusalMessage(plan: Extract<ClipboardPastePlan, { ok: false }>): string {
  return plan.trackName ? plan.reason + '：' + plan.trackName : plan.reason;
}

/**
 * Freezes the current state of the selected clips. Unrelated page edits after
 * the copy must not change what the clipboard pastes. Locked members are fine:
 * copying only reads. Returns null for an empty or stale selection.
 */
export function captureClipboard(
  page: Page,
  projectId: string,
  refs: readonly ClipRef[],
): TimelineClipboard | null {
  const extent = pageExtent(page);
  const seen = new Set<string>();
  const selected: Array<{ ref: ClipRef; range: TimeRange }> = [];
  for (const ref of refs) {
    const key = clipRefKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    const range = clipRange(page, ref, extent);
    if (range) selected.push({ ref, range });
  }
  if (!selected.length) return null;
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const item of selected) {
    start = Math.min(start, item.range.start);
    end = Math.max(end, item.range.end);
  }
  const counts = new Map<string, number>();
  for (const item of selected) {
    const groupId = clipGroupId(page, item.ref);
    if (groupId) counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
  }
  const entries: ClipboardEntry[] = selected.map((item) => {
    const groupId = clipGroupId(page, item.ref);
    const groupKey = groupId && (counts.get(groupId) ?? 0) >= 2 ? groupId : null;
    // Offsets live on the same 1 ms authoring grid as every edited time.
    const offset = roundMilliseconds(item.range.start - start);
    if (item.ref.kind === 'layer') {
      const layer = findClip(page, item.ref) as Layer;
      const { id: _id, trackId, appearAt: _appearAt, groupId: _groupId, ...rest } = layer;
      return { kind: 'layer', trackId, offset, groupKey, layer: structuredClone(rest) };
    }
    const clip = findClip(page, item.ref) as AudioClip;
    const { id: _id, trackId, startAt: sourceStartAt, groupId: _groupId, ...rest } = clip;
    return {
      kind: 'audio',
      trackId,
      offset,
      groupKey,
      sourceStartAt,
      audio: structuredClone(rest),
    };
  });
  return {
    projectId,
    pageId: page.id,
    span: roundMilliseconds(Math.max(0, end - start)),
    entries,
  };
}

type PendingMove = {
  ref: ClipRef;
  kind: 'layer' | 'audio';
  id: string;
  trackId: string;
  start: number;
};

type FinalRange = { start: number; end: number; moved: boolean };

function clipEndAfter(start: number, end: number | null, extent: number): number {
  return end === null ? Math.max(extent, start) : start + end;
}

/**
 * Plans a page-local paste without touching the project. The command layer
 * applies the plan in one undo step; the UI can call this first to disable the
 * paste entry with the same reason the command would report.
 *
 * Rules (design 2.2): the selection footprint [playhead, playhead + span) is
 * inserted into every target track; clips starting at or after the playhead
 * shift by one uniform delta; a clip that contains the playhead keeps its whole
 * duration and moves to the end of the pasted footprint; groups move together
 * and a locked track, collision or time overflow cancels the whole paste.
 */
export function planClipboardPaste(
  page: Page,
  clipboard: TimelineClipboard,
  at: number,
): ClipboardPastePlan {
  if (!clipboard.entries.length) return refuse('CLIPBOARD_EMPTY');
  if (clipboard.pageId !== page.id) return refuse('PAGE_MISMATCH');
  const extent = pageExtent(page);
  const playhead = roundMilliseconds(at);
  const span = Math.max(0, clipboard.span);
  const objectTracks = new Map(page.objectTracks.map((track) => [track.id, track]));
  const audioTracks = new Map(page.audioTracks.map((track) => [track.id, track]));
  const targetObjectTracks = new Set<string>();
  const targetAudioTracks = new Set<string>();
  for (const entry of clipboard.entries) {
    const track =
      entry.kind === 'layer' ? objectTracks.get(entry.trackId) : audioTracks.get(entry.trackId);
    if (!track) return refuse('INVALID_TRACK', undefined, entry.trackId);
    if (track.locked) return refuse('LOCKED_TRACK', track);
    if (entry.kind === 'layer') targetObjectTracks.add(entry.trackId);
    else targetAudioTracks.add(entry.trackId);
  }

  // Rule 2: use the largest displacement any target track needs, so clips on
  // different tracks stay in sync when the playhead cuts through a clip.
  let delta = span;
  for (const layer of page.layers) {
    if (!targetObjectTracks.has(layer.trackId)) continue;
    const range = layerClipRange(page, layer, extent);
    if (range.start < playhead - TIME_EPSILON && playhead < range.end - TIME_EPSILON)
      delta = Math.max(delta, playhead + span - range.start);
  }
  for (const clip of page.audioClips) {
    if (!targetAudioTracks.has(clip.trackId)) continue;
    const range = audioClipRange(clip);
    if (range.start < playhead - TIME_EPSILON && playhead < range.end - TIME_EPSILON)
      delta = Math.max(delta, playhead + span - range.start);
  }

  const moves = new Map<string, PendingMove>();
  const addMove = (ref: ClipRef, trackId: string, start: number) => {
    const key = clipRefKey(ref);
    if (moves.has(key)) return;
    moves.set(key, {
      ref,
      kind: ref.kind,
      id: ref.id,
      trackId,
      start: roundMilliseconds(start + delta),
    });
  };
  for (const layer of page.layers) {
    if (!targetObjectTracks.has(layer.trackId)) continue;
    const range = layerClipRange(page, layer, extent);
    if (
      range.start >= playhead - TIME_EPSILON ||
      (range.start < playhead - TIME_EPSILON && playhead < range.end - TIME_EPSILON)
    )
      addMove({ kind: 'layer', id: layer.id }, layer.trackId, range.start);
  }
  for (const clip of page.audioClips) {
    if (!targetAudioTracks.has(clip.trackId)) continue;
    const range = audioClipRange(clip);
    if (
      range.start >= playhead - TIME_EPSILON ||
      (range.start < playhead - TIME_EPSILON && playhead < range.end - TIME_EPSILON)
    )
      addMove({ kind: 'audio', id: clip.id }, clip.trackId, range.start);
  }

  // Rule 3: a moved group member drags the whole group along.
  const queue = [...moves.keys()];
  while (queue.length) {
    const move = moves.get(queue.pop()!);
    if (!move) continue;
    const groupId = clipGroupId(page, move.ref);
    if (!groupId) continue;
    for (const member of groupMembers(page, groupId)) {
      const key = clipRefKey(member);
      if (moves.has(key)) continue;
      const track = clipTrack(page, member);
      if (!track) return refuse('INVALID_TRACK', undefined, move.trackId);
      if (track.locked) return refuse('LOCKED_TRACK', track as ObjectTrack | AudioTrack);
      const start = clipStart(page, member);
      if (start === null) continue;
      moves.set(key, {
        ref: member,
        kind: member.kind,
        id: member.id,
        trackId: findClip(page, member)!.trackId,
        start: roundMilliseconds(start + delta),
      });
      queue.push(key);
    }
  }

  for (const move of moves.values()) {
    if (move.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === move.id);
      if (layer?.locked)
        return { ok: false, reason: 'LOCKED_LAYER', trackId: move.trackId, trackName: layer.name };
    }
    if (move.start > PAGE_TIME_LIMIT + TIME_EPSILON)
      return refuse('TIME_LIMIT', undefined, move.trackId);
  }

  const clips: PasteSlot[] = clipboard.entries.map((entry) => {
    const startAt = roundMilliseconds(playhead + entry.offset);
    return entry.kind === 'layer'
      ? { kind: 'layer', trackId: entry.trackId, startAt, layer: entry.layer }
      : {
          kind: 'audio',
          trackId: entry.trackId,
          startAt,
          sourceStartAt: entry.sourceStartAt,
          audio: entry.audio,
        };
  });
  for (const slot of clips)
    if (slot.startAt < 0 || slot.startAt > PAGE_TIME_LIMIT + TIME_EPSILON)
      return refuse('TIME_LIMIT', undefined, slot.trackId);

  // Rule 1/3: validate every final position before the command commits.
  const affectedObject = new Set<string>(targetObjectTracks);
  const affectedAudio = new Set<string>(targetAudioTracks);
  for (const move of moves.values())
    if (move.kind === 'layer') affectedObject.add(move.trackId);
    else affectedAudio.add(move.trackId);
  const checkTrack = (
    track: ObjectTrack | AudioTrack,
    ranges: FinalRange[],
  ): ClipboardPastePlan | null => {
    ranges.sort((left, right) => left.start - right.start);
    let maxEnd = Number.NEGATIVE_INFINITY;
    let maxMoved = false;
    for (const range of ranges) {
      if (range.start < maxEnd - TIME_EPSILON && (range.moved || maxMoved))
        return refuse('CLIP_OVERLAP', track);
      if (range.end > maxEnd) {
        maxEnd = range.end;
        maxMoved = range.moved;
      }
    }
    return null;
  };
  for (const trackId of affectedObject) {
    const track = objectTracks.get(trackId);
    if (!track) continue;
    const ranges: FinalRange[] = [];
    for (const layer of page.layers) {
      if (layer.trackId !== trackId) continue;
      const move = moves.get(clipRefKey({ kind: 'layer', id: layer.id }));
      const start = move ? move.start : layer.appearAt;
      ranges.push({
        start,
        end: clipEndAfter(start, layer.duration, extent),
        moved: Boolean(move),
      });
    }
    for (const slot of clips) {
      if (slot.kind !== 'layer' || slot.trackId !== trackId) continue;
      ranges.push({
        start: slot.startAt,
        end: clipEndAfter(slot.startAt, slot.layer.duration, extent),
        moved: true,
      });
    }
    const failure = checkTrack(track, ranges);
    if (failure) return failure;
  }
  for (const trackId of affectedAudio) {
    const track = audioTracks.get(trackId);
    if (!track) continue;
    const ranges: FinalRange[] = [];
    for (const clip of page.audioClips) {
      if (clip.trackId !== trackId) continue;
      const move = moves.get(clipRefKey({ kind: 'audio', id: clip.id }));
      const start = move ? move.start : clip.startAt;
      ranges.push({ start, end: start + clip.duration, moved: Boolean(move) });
    }
    for (const slot of clips) {
      if (slot.kind !== 'audio' || slot.trackId !== trackId) continue;
      ranges.push({ start: slot.startAt, end: slot.startAt + slot.audio.duration, moved: true });
    }
    const failure = checkTrack(track, ranges);
    if (failure) return failure;
  }

  const groups: Array<{ key: string; indexes: number[] }> = [];
  const groupIndexes = new Map<string, number[]>();
  clipboard.entries.forEach((entry, index) => {
    if (!entry.groupKey) return;
    const list = groupIndexes.get(entry.groupKey) ?? [];
    list.push(index);
    groupIndexes.set(entry.groupKey, list);
  });
  for (const [key, indexes] of groupIndexes) if (indexes.length >= 2) groups.push({ key, indexes });

  return {
    ok: true,
    delta,
    moves: [...moves.values()].map((move) => ({ kind: move.kind, id: move.id, start: move.start })),
    clips,
    groups,
  };
}
