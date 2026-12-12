import type { AudioClip, Command, Page } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/timeline-model';
import { canSplitAudioClip, MIN_AUDIO_SPLIT_SECONDS } from '../core/audio-effects';
import {
  audioTrackGap,
  clipGroupId,
  clipLocked,
  clipRefKey,
  groupMembers,
  layerClipEnd,
  MIN_CLIP_SECONDS,
  roundMilliseconds,
  trackGap,
  type ClipRef,
} from '../core/timeline-model';
import { audioTrackLabel } from './timeline-scale';

/** One page-local second range a group of clips may shift together. */
export type ShiftLimit = { min: number; max: number };

/**
 * The timeline's forward ("track select") hit test: every unlocked clip whose
 * range intersects [at, +infinity). A clip that ends exactly at `at` is left
 * out, matching a half-open [start, end) clip range.
 *
 * `track` restricts only the initial hit test (the pointer track). A hit that
 * belongs to a group expands to every member, including members before `at` or
 * on another track, so `clips.move` keeps whole groups consistent. A group with
 * any member on a locked track is skipped whole instead of being selected
 * partially, because the command layer would refuse it.
 */
export type ForwardSelectionOptions = {
  at: number;
  /** Playback duration; open-ended legacy layers end at the page extent. */
  duration: number;
  /** When set, only clips on this object/audio track seed the selection. */
  track?: { id: string; kind: ClipRef['kind'] };
};

export type ForwardSelectionResult = {
  refs: ClipRef[];
  /** Group ids left out because at least one member sits on a locked track. */
  blockedGroups: string[];
};

export function forwardSelection(
  page: Page,
  options: ForwardSelectionOptions,
): ForwardSelectionResult {
  const at = Number.isFinite(options.at) ? options.at : 0;
  const extent = Number.isFinite(options.duration) ? options.duration : 0;
  const scoped = options.track;
  const hits: ClipRef[] = [];
  for (const layer of page.layers) {
    if (scoped && (scoped.kind !== 'layer' || layer.trackId !== scoped.id)) continue;
    if (layerClipEnd(page, layer, extent) <= at) continue;
    if (layer.locked || page.objectTracks.find((track) => track.id === layer.trackId)?.locked)
      continue;
    hits.push({ kind: 'layer', id: layer.id });
  }
  for (const clip of page.audioClips) {
    if (scoped && (scoped.kind !== 'audio' || clip.trackId !== scoped.id)) continue;
    if (clip.startAt + clip.duration <= at) continue;
    if (page.audioTracks.find((track) => track.id === clip.trackId)?.locked) continue;
    hits.push({ kind: 'audio', id: clip.id });
  }
  const refs = new Map<string, ClipRef>();
  const blockedGroups: string[] = [];
  const seenGroups = new Set<string>();
  for (const ref of hits) {
    const groupId = clipGroupId(page, ref);
    if (!groupId) {
      refs.set(clipRefKey(ref), ref);
      continue;
    }
    if (seenGroups.has(groupId)) continue;
    seenGroups.add(groupId);
    const members = groupMembers(page, groupId);
    if (members.some((member) => clipLocked(page, member))) {
      blockedGroups.push(groupId);
      continue;
    }
    for (const member of members) refs.set(clipRefKey(member), member);
  }
  return { refs: [...refs.values()], blockedGroups };
}

/** A shallow page copy with every moving clip removed from track occupancy. */
export function withoutMovingClips(page: Page, refs: readonly ClipRef[]): Page {
  const moving = new Set(refs.map(clipRefKey));
  return {
    ...page,
    layers: page.layers.filter((layer) => !moving.has('layer:' + layer.id)),
    audioClips: page.audioClips.filter((clip) => !moving.has('audio:' + clip.id)),
  };
}

/**
 * Uniform shift range for a multi-clip drag. Every member is checked on its own
 * track against the clips that stay put, so a forward selection can slide right
 * past its own members yet still stop at a neighbour the user did not select.
 */
export function groupShiftLimits(
  page: Page,
  refs: readonly ClipRef[],
  duration: number,
): ShiftLimit {
  if (!refs.length) return { min: 0, max: 0 };
  const still = withoutMovingClips(page, refs);
  let min = Number.NEGATIVE_INFINITY;
  let max = Number.POSITIVE_INFINITY;
  for (const ref of refs) {
    if (ref.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === ref.id);
      if (!layer) continue;
      const start = layer.appearAt;
      const end = layerClipEnd(page, layer, duration);
      const length = end - start;
      const gap = trackGap(still, layer.trackId, null, start, end, duration) ?? {
        start: 0,
        end: Number.POSITIVE_INFINITY,
      };
      const maxStart =
        layer.duration === null
          ? Math.min(gap.end, duration) - MIN_CLIP_SECONDS
          : Math.min(gap.end, PAGE_TIME_LIMIT) - length;
      min = Math.max(min, gap.start - start);
      max = Math.min(max, Math.max(gap.start, maxStart) - start);
    } else {
      const clip = page.audioClips.find((item) => item.id === ref.id);
      if (!clip) continue;
      const start = clip.startAt;
      const end = start + clip.duration;
      const gap = audioTrackGap(still, clip.trackId, null, start, end) ?? {
        start: 0,
        end: Number.POSITIVE_INFINITY,
      };
      const maxStart = Math.max(gap.start, Math.min(gap.end, PAGE_TIME_LIMIT) - clip.duration);
      min = Math.max(min, gap.start - start);
      max = Math.min(max, maxStart - start);
    }
  }
  if (!Number.isFinite(min)) min = 0;
  if (!Number.isFinite(max)) max = 0;
  if (max < min) return { min: 0, max: 0 };
  return { min, max };
}

/** Legal source range for the slip (外滑) tool. */
export type SlipBounds = {
  min: number;
  max: number;
  /** False when the asset duration is unknown; a slip must not be written. */
  known: boolean;
  sourceDuration: number;
};

/**
 * Source boundaries mirror the existing clip rules: a one-shot clip may only
 * move inside `[0, assetDuration - duration]`, while a looped clip wraps and
 * may use the whole first source cycle. A legacy offset that already exceeds
 * the strict cap stays reachable but never grows further.
 */
export function slipBounds(
  clip: Pick<AudioClip, 'duration' | 'offset' | 'loop'>,
  assetDuration: number | null | undefined,
): SlipBounds {
  const sourceDuration =
    typeof assetDuration === 'number' && Number.isFinite(assetDuration)
      ? Math.max(0, assetDuration)
      : 0;
  if (!(sourceDuration > 0)) return { min: 0, max: 0, known: false, sourceDuration: 0 };
  const current = Math.max(0, clip.offset);
  const cap = clip.loop ? sourceDuration : sourceDuration - clip.duration;
  const max = Math.min(PAGE_TIME_LIMIT, Math.max(0, cap, current));
  return { min: 0, max, known: true, sourceDuration };
}

/** Offset after dragging `deltaSeconds` inside the legal source range. */
export function slipOffsetAt(
  bounds: SlipBounds,
  initialOffset: number,
  deltaSeconds: number,
): number {
  if (!bounds.known) return initialOffset;
  const base = Number.isFinite(initialOffset) ? initialOffset : 0;
  const delta = Number.isFinite(deltaSeconds) ? deltaSeconds : 0;
  return Math.min(bounds.max, Math.max(bounds.min, base + delta));
}

/**
 * The only command the slip tool may emit on release: one `audio.patch` whose
 * sole field is `offset` (the core shifts audio keyframes from that same delta).
 * Zero movement or a cancelled gesture returns null so nothing is written.
 */
export function planSlipCommit(
  pageId: string,
  clipId: string,
  initialOffset: number,
  nextOffset: number,
): Command | null {
  if (!Number.isFinite(nextOffset)) return null;
  const offset = Math.min(PAGE_TIME_LIMIT, Math.max(0, roundMilliseconds(nextOffset)));
  const initial = roundMilliseconds(Number.isFinite(initialOffset) ? initialOffset : 0);
  if (offset === initial) return null;
  return { type: 'audio.patch', pageId, clipId, patch: { offset } };
}

export type RazorPlan =
  | { ok: true; command: Command }
  | { ok: false; reason: 'not-found' | 'locked' | 'boundary'; message: string };

/**
 * Razor click target: the split happens at the pointer second (never the
 * playhead), only on a local audio clip, using the core 0.05 s minimum piece.
 */
export function planRazorSplit(page: Page, clipId: string, at: number): RazorPlan {
  const clip = page.audioClips.find((item) => item.id === clipId);
  if (!clip) return { ok: false, reason: 'not-found', message: '音频片段不存在' };
  const index = page.audioTracks.findIndex((track) => track.id === clip.trackId);
  if (page.audioTracks[index]?.locked)
    return {
      ok: false,
      reason: 'locked',
      message: audioTrackLabel(index) + ' 已锁定，先解锁再剪开',
    };
  const cut = roundMilliseconds(Number.isFinite(at) ? at : 0);
  if (!canSplitAudioClip(clip, cut))
    return {
      ok: false,
      reason: 'boundary',
      message: '点击位置需位于音频片段内部，距两端至少 ' + MIN_AUDIO_SPLIT_SECONDS + ' 秒',
    };
  return { ok: true, command: { type: 'audio.split', pageId: page.id, clipId, at: cut } };
}
