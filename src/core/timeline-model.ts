import { uid } from './ids';
import type { AudioClip, AudioTrack, Layer, Motion, ObjectTrack, Page } from './project';
import { layerAnimationDuration } from './layer-animation';

/** Default number of object and audio tracks on a fresh page. */
export const DEFAULT_OBJECT_TRACKS = 3;
export const DEFAULT_AUDIO_TRACKS = 3;
/** New image and text clips last this long; legacy clips without duration stay open-ended. */
export const DEFAULT_CLIP_SECONDS = 5;
export const MIN_CLIP_SECONDS = 0.1;
/** Largest page-local timestamp (seconds) accepted by the timeline model. */
export const PAGE_TIME_LIMIT = 3600;
/** Smallest authoring step: edited timeline values are stored in whole milliseconds. */
export const MILLISECOND = 0.001;
/** Time comparisons need a tolerance because drag maths is floating point. */
export const TIME_EPSILON = 0.0005;

/** Rounds a page-local second to the 1 ms authoring grid. */
export function roundMilliseconds(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 1000) / 1000;
}

/** True when two page-local seconds address the same millisecond. */
export function sameMillisecond(left: number, right: number): boolean {
  return Math.round(left * 1000) === Math.round(right * 1000);
}

/** True when a motion effect carries at least one authored keyframe. */
export function hasMotionKeyframes(motion: Motion | null | undefined): boolean {
  if (!motion) return false;
  return motion.rotation.length > 0 || motion.translate.length > 0 || motion.scale.length > 0;
}

/**
 * Latest page-local second reachable by a layer's enabled effects. Fixed-length
 * clips deliberately stop at their authored end so static motion, opacity or a
 * fade cannot silently stretch the clip or the page. Open-ended legacy clips
 * only count effects that actually animate or fade.
 */
export function layerEffectEnd(
  layer: Pick<
    Layer,
    'appearAt' | 'duration' | 'motion' | 'opacity' | 'effect' | 'enterAnimation' | 'exitAnimation'
  >,
): number {
  if (layer.duration !== null) return layer.appearAt + layer.duration;
  let end = layer.appearAt;
  const motion = layer.motion;
  if (motion && motion.enabled !== false && hasMotionKeyframes(motion)) {
    end = Math.max(end, layer.appearAt + motion.delay + motion.duration);
  }
  const opacity = layer.opacity;
  const opacityKeys = opacity?.enabled !== false ? (opacity?.keyframes ?? []) : [];
  for (const key of opacityKeys) end = Math.max(end, layer.appearAt + key.at);
  // An open-ended clip must be long enough to finish its enter and exit presets.
  // The legacy fade only counts while it is still the single source of truth
  // (no explicit enterAnimation); an explicit preset suppresses it entirely so
  // the fade can never run twice.
  const enterDuration =
    layer.enterAnimation === undefined
      ? layer.effect.type === 'fade' && layer.effect.enabled !== false
        ? layer.effect.duration
        : 0
      : layerAnimationDuration(layer.enterAnimation);
  const exitDuration = layerAnimationDuration(layer.exitAnimation);
  const animationTotal = enterDuration + exitDuration;
  if (animationTotal > 0) end = Math.max(end, layer.appearAt + animationTotal);
  return roundMilliseconds(end);
}

export type TimeRange = { start: number; end: number };

export function newObjectTrack(name = '对象'): ObjectTrack {
  return { id: uid(), name, locked: false, visible: true };
}

export function newAudioTrack(name = '音频'): AudioTrack {
  return { id: uid(), name, muted: false, locked: false };
}

export function newAudioClip(input: {
  trackId: string;
  assetId: string;
  startAt: number;
  duration: number;
  offset?: number;
  volume?: number;
  loop?: boolean;
}): AudioClip {
  return {
    id: uid(),
    trackId: input.trackId,
    assetId: input.assetId,
    startAt: input.startAt,
    duration: input.duration,
    offset: input.offset ?? 0,
    volume: input.volume ?? 0.8,
    loop: input.loop ?? false,
    enabled: true,
    groupId: null,
  };
}

export function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function overlaps(left: TimeRange, right: TimeRange, epsilon = TIME_EPSILON): boolean {
  return left.start < right.end - epsilon && right.start < left.end - epsilon;
}

/** Latest page-local second touched by a clip, motion window, track or page floor. */
export function pageExtent(page: Page, minimum = 0): number {
  let end = Math.max(minimum, page.minimumDuration ?? 0);
  for (const layer of page.layers) {
    end = Math.max(end, layer.appearAt);
    end = Math.max(end, layerEffectEnd(layer));
  }
  for (const clip of page.audioClips) end = Math.max(end, clip.startAt + clip.duration);
  for (const track of [page.music, page.voice]) {
    if (!track) continue;
    end = Math.max(end, track.startAt);
  }
  return end;
}

export function layerClipEnd(page: Page, layer: Layer, extent = pageExtent(page)): number {
  if (layer.duration !== null) return layer.appearAt + layer.duration;
  return Math.max(extent, layer.appearAt);
}

export function layerClipRange(page: Page, layer: Layer, extent = pageExtent(page)): TimeRange {
  return { start: layer.appearAt, end: layerClipEnd(page, layer, extent) };
}

export function layerTrack(page: Page, layer: Layer): ObjectTrack | undefined {
  return page.objectTracks.find((track) => track.id === layer.trackId);
}

export function layerTrackVisible(page: Page, layer: Layer): boolean {
  const track = layerTrack(page, layer);
  return track ? track.visible : true;
}

export function audioTrackMuted(page: Page, trackId: string): boolean {
  return page.audioTracks.find((track) => track.id === trackId)?.muted ?? false;
}

/** True when the track is neither muted nor excluded by another solo track. */
export function audioTrackAudible(page: Page, trackId: string): boolean {
  const track = page.audioTracks.find((item) => item.id === trackId);
  if (track?.muted) return false;
  const hasSolo = page.audioTracks.some((item) => item.solo === true);
  return !hasSolo || track?.solo === true;
}

/** A disabled clip, a muted track or a non-solo track during solo never sounds. */
export function audioClipPlayable(
  page: Page,
  clip: Pick<AudioClip, 'trackId' | 'enabled'>,
): boolean {
  return clip.enabled && audioTrackAudible(page, clip.trackId);
}

export function objectTrackIndex(page: Page, trackId: string): number {
  return page.objectTracks.findIndex((track) => track.id === trackId);
}

/** Keep the flat layer list aligned with track order; later entries draw in front. */
export function sortLayersByTrack(page: Page): void {
  const rank = new Map(page.objectTracks.map((track, index) => [track.id, index]));
  const stable = page.layers.map((layer, index) => ({ layer, index }));
  stable.sort((left, right) => {
    const a = rank.get(left.layer.trackId) ?? page.objectTracks.length;
    const b = rank.get(right.layer.trackId) ?? page.objectTracks.length;
    // Bottom tracks first: a larger track index is further back.
    if (a !== b) return b - a;
    return left.index - right.index;
  });
  page.layers = stable.map((item) => item.layer);
}

export function layersOnTrack(page: Page, trackId: string): Layer[] {
  return page.layers.filter((layer) => layer.trackId === trackId);
}

/** Track families shared by the timeline UI and the track.delete command. */
export type TimelineTrackGroup = 'object' | 'audio';

/** Refusal codes are also the error codes the command layer rethrows. */
export type TrackDeleteRefusal = 'INVALID_TRACK' | 'LOCKED_TRACK' | 'LAST_TRACK';

export type DeleteTimelineTrackResult =
  | { ok: true; removedClipIds: string[] }
  | {
      ok: false;
      /** Why nothing changed; the command layer rethrows it as the error code. */
      reason: TrackDeleteRefusal;
      removedClipIds: string[];
    };

/** Refusal codes for moving one track inside its own family. */
export type TrackReorderRefusal = 'INVALID_TRACK' | 'LOCKED_TRACK' | 'INVALID_TRACK_INDEX';

export type ReorderTimelineTrackResult =
  | { ok: true; fromIndex: number; toIndex: number }
  | { ok: false; reason: TrackReorderRefusal };

/**
 * Moves one track to its final zero-based top-to-bottom index. Only the moved
 * track must be unlocked; other tracks may pass a locked track. Object moves
 * re-sort the flat layer list so canvas and playback stacking follow the new
 * track order, while every clip keeps its own fields and track assignment.
 */
export function reorderTimelineTrack(
  page: Page,
  group: TimelineTrackGroup,
  trackId: string,
  toIndex: number,
): ReorderTimelineTrackResult {
  const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
  const fromIndex = tracks.findIndex((track) => track.id === trackId);
  if (fromIndex < 0) return { ok: false, reason: 'INVALID_TRACK' };
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= tracks.length)
    return { ok: false, reason: 'INVALID_TRACK_INDEX' };
  if (tracks[fromIndex].locked) return { ok: false, reason: 'LOCKED_TRACK' };
  if (fromIndex === toIndex) return { ok: true, fromIndex, toIndex };
  if (group === 'object') {
    const [track] = page.objectTracks.splice(fromIndex, 1);
    page.objectTracks.splice(toIndex, 0, track);
    sortLayersByTrack(page);
  } else {
    const [track] = page.audioTracks.splice(fromIndex, 1);
    page.audioTracks.splice(toIndex, 0, track);
  }
  return { ok: true, fromIndex, toIndex };
}

/** A track is deletable when it exists, is unlocked and is not the last of its family. */
export function canDeleteTimelineTrack(
  page: Page,
  group: TimelineTrackGroup,
  trackId: string,
): boolean {
  const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
  const index = tracks.findIndex((track) => track.id === trackId);
  if (index < 0) return false;
  if (tracks[index].locked || tracks.length <= 1) return false;
  if (group === 'object' && page.layers.some((layer) => layer.trackId === trackId && layer.locked))
    return false;
  return true;
}

/**
 * Removes one object or audio track together with every clip it owns. Clips are
 * dropped in the same step as the track so validation cannot hand them to a
 * fresh track, which would make the deleted track reappear on reopen. Locked
 * tracks and the last track of a family are refused; the UI disables that entry.
 */
export function deleteTimelineTrack(
  page: Page,
  group: TimelineTrackGroup,
  trackId: string,
): DeleteTimelineTrackResult {
  const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
  const track = tracks.find((candidate) => candidate.id === trackId);
  if (!track) return { ok: false, reason: 'INVALID_TRACK', removedClipIds: [] };
  if (track.locked) return { ok: false, reason: 'LOCKED_TRACK', removedClipIds: [] };
  if (tracks.length <= 1) return { ok: false, reason: 'LAST_TRACK', removedClipIds: [] };
  const removedClipIds: string[] = [];
  if (group === 'object') {
    for (const layer of page.layers) if (layer.trackId === trackId) removedClipIds.push(layer.id);
    page.layers = page.layers.filter((layer) => layer.trackId !== trackId);
    page.objectTracks = page.objectTracks.filter((candidate) => candidate.id !== trackId);
  } else {
    for (const clip of page.audioClips) if (clip.trackId === trackId) removedClipIds.push(clip.id);
    page.audioClips = page.audioClips.filter((clip) => clip.trackId !== trackId);
    page.audioTracks = page.audioTracks.filter((candidate) => candidate.id !== trackId);
  }
  return { ok: true, removedClipIds };
}

function occupancyRange(layer: Layer): TimeRange {
  return {
    start: layer.appearAt,
    end: layer.duration === null ? Number.POSITIVE_INFINITY : layer.appearAt + layer.duration,
  };
}

function hasObjectRoom(
  page: Page,
  trackId: string,
  range: TimeRange,
  extent: number,
  ignoreLayerId?: string,
): boolean {
  return !layersOnTrack(page, trackId).some(
    (layer) => layer.id !== ignoreLayerId && overlaps(occupancyRange(layer), range),
  );
}

/** Nearest preferred track order: the requested track, then by distance from it. */
function candidateOrder<T extends { id: string }>(tracks: T[], preferredId?: string): T[] {
  if (!preferredId) return [...tracks];
  const index = tracks.findIndex((track) => track.id === preferredId);
  if (index < 0) return [...tracks];
  return [tracks[index], ...tracks.slice(0, index).reverse(), ...tracks.slice(index + 1)];
}

export function findFreeObjectTrack(
  page: Page,
  start: number,
  duration: number,
  preferredId?: string,
  ignoreLayerId?: string,
): ObjectTrack | null {
  const extent = pageExtent(page);
  const range = { start, end: start + duration };
  for (const track of candidateOrder(page.objectTracks, preferredId)) {
    if (track.locked) continue;
    if (hasObjectRoom(page, track.id, range, extent, ignoreLayerId)) return track;
  }
  return null;
}

/** Finds a free track for a new object clip, adding a top track when none fits. */
export function placeObjectTrack(
  page: Page,
  start: number,
  duration: number,
  preferredId?: string,
): ObjectTrack {
  const found = findFreeObjectTrack(page, start, duration, preferredId);
  if (found) return found;
  const track = newObjectTrack();
  page.objectTracks.unshift(track);
  return track;
}

export function audioClipRange(clip: AudioClip, extent = 0): TimeRange {
  return { start: clip.startAt, end: clip.startAt + Math.max(clip.duration, extent) };
}

/** Stable reference to either timeline clip family. */
export type ClipRef = { kind: 'layer'; id: string } | { kind: 'audio'; id: string };

export function clipRefKey(ref: ClipRef): string {
  return ref.kind + ':' + ref.id;
}

export function findClip(page: Page, ref: ClipRef): Layer | AudioClip | null {
  if (ref.kind === 'layer') return page.layers.find((layer) => layer.id === ref.id) ?? null;
  return page.audioClips.find((clip) => clip.id === ref.id) ?? null;
}

/** Time span a clip occupies; open-ended legacy layers end at the page extent. */
export function clipRange(page: Page, ref: ClipRef, extent = pageExtent(page)): TimeRange | null {
  if (ref.kind === 'layer') {
    const layer = page.layers.find((item) => item.id === ref.id);
    return layer ? layerClipRange(page, layer, extent) : null;
  }
  const clip = page.audioClips.find((item) => item.id === ref.id);
  return clip ? audioClipRange(clip) : null;
}

export function clipStart(page: Page, ref: ClipRef): number | null {
  return clipRange(page, ref)?.start ?? null;
}

export function clipTrack(page: Page, ref: ClipRef): ObjectTrack | AudioTrack | undefined {
  if (ref.kind === 'layer') {
    const layer = page.layers.find((item) => item.id === ref.id);
    return layer ? page.objectTracks.find((track) => track.id === layer.trackId) : undefined;
  }
  const clip = page.audioClips.find((item) => item.id === ref.id);
  return clip ? page.audioTracks.find((track) => track.id === clip.trackId) : undefined;
}

export function clipLocked(page: Page, ref: ClipRef): boolean {
  if (ref.kind === 'layer') {
    const layer = page.layers.find((item) => item.id === ref.id);
    if (layer?.locked) return true;
  }
  return clipTrack(page, ref)?.locked ?? false;
}

export function clipGroupId(page: Page, ref: ClipRef): string | null {
  return findClip(page, ref)?.groupId ?? null;
}

/** Every clip grouped under one id, ordered object clips first then audio clips. */
export function groupMembers(page: Page, groupId: string): ClipRef[] {
  const members: ClipRef[] = [];
  if (!groupId) return members;
  for (const layer of page.layers)
    if (layer.groupId === groupId) members.push({ kind: 'layer', id: layer.id });
  for (const clip of page.audioClips)
    if (clip.groupId === groupId) members.push({ kind: 'audio', id: clip.id });
  return members;
}

/** Span of a selection, gaps included; the paste footprint uses this. */
export function clipSelectionSpan(
  page: Page,
  refs: readonly ClipRef[],
  extent = pageExtent(page),
): { start: number; end: number; span: number } | null {
  const seen = new Set<string>();
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const ref of refs) {
    const key = clipRefKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    const range = clipRange(page, ref, extent);
    if (!range) continue;
    start = Math.min(start, range.start);
    end = Math.max(end, range.end);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end, span: Math.max(0, end - start) };
}

function hasAudioRoom(
  page: Page,
  trackId: string,
  range: TimeRange,
  ignoreClipId?: string,
): boolean {
  return !page.audioClips.some(
    (clip) =>
      clip.id !== ignoreClipId && clip.trackId === trackId && overlaps(audioClipRange(clip), range),
  );
}

export function findFreeAudioTrack(
  page: Page,
  start: number,
  duration: number,
  preferredId?: string,
  ignoreClipId?: string,
): AudioTrack | null {
  const range = { start, end: start + duration };
  for (const track of candidateOrder(page.audioTracks, preferredId)) {
    if (!track.locked && hasAudioRoom(page, track.id, range, ignoreClipId)) return track;
  }
  return null;
}

/** Audio tracks are added at the bottom, matching the design's downward numbering. */
export function placeAudioTrack(
  page: Page,
  start: number,
  duration: number,
  preferredId?: string,
): AudioTrack {
  const found = findFreeAudioTrack(page, start, duration, preferredId);
  if (found) return found;
  const track = newAudioTrack();
  page.audioTracks.push(track);
  return track;
}

/**
 * The free interval around a clip on one track. Returning null means the target
 * track already has a clip at the original position, so a cross-track move must
 * stay where it is instead of jumping through it.
 */
export function trackGap(
  page: Page,
  trackId: string,
  layerId: string | null,
  start: number,
  end: number,
  extent = pageExtent(page),
): TimeRange | null {
  if (layerId) {
    const layer = page.layers.find((item) => item.id === layerId);
    if (layer && layer.trackId !== trackId) {
      const range = { start, end };
      if (layersOnTrack(page, trackId).some((other) => overlaps(occupancyRange(other), range)))
        return null;
    }
  }
  let left = 0;
  let right = Number.POSITIVE_INFINITY;
  for (const layer of layersOnTrack(page, trackId)) {
    if (layer.id === layerId) continue;
    const range = occupancyRange(layer);
    if (range.end <= start + TIME_EPSILON) left = Math.max(left, range.end);
    else if (range.start >= end - TIME_EPSILON) right = Math.min(right, range.start);
    else return null;
  }
  return { start: left, end: right };
}

export function audioTrackGap(
  page: Page,
  trackId: string,
  clipId: string | null,
  start: number,
  end: number,
): TimeRange | null {
  if (clipId) {
    const clip = page.audioClips.find((item) => item.id === clipId);
    if (clip && clip.trackId !== trackId) {
      const range = { start, end };
      if (
        page.audioClips.some(
          (other) =>
            other.id !== clipId &&
            other.trackId === trackId &&
            overlaps(audioClipRange(other), range),
        )
      )
        return null;
    }
  }
  let left = 0;
  let right = Number.POSITIVE_INFINITY;
  for (const clip of page.audioClips) {
    if (clip.id === clipId || clip.trackId !== trackId) continue;
    const range = audioClipRange(clip);
    if (range.end <= start + TIME_EPSILON) left = Math.max(left, range.end);
    else if (range.start >= end - TIME_EPSILON) right = Math.min(right, range.start);
    else return null;
  }
  return { start: left, end: right };
}
