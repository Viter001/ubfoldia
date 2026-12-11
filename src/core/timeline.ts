import type { KeyframeEasing, Layer, Motion, Page, Project, Track } from './project';
import { evaluateEasing } from './effects';
import { sampleSpatialSegment } from './spatial-motion';
import {
  audioClipPlayable,
  layerEffectEnd,
  MILLISECOND,
  roundMilliseconds,
} from './timeline-model';

/** Default transform origin used when an old project has no pivot yet. */
export const DEFAULT_PIVOT = { x: 0.5, y: 0.5 } as const;

/** Integer millisecond index used to compare keyframe times exactly. */
function toMilliseconds(value: number): number {
  return Math.round(value * 1000);
}

export type MotionSample = {
  /** Rotation in degrees around the layer pivot. */
  angle: number;
  /** Page-pixel translation applied after rotation around the pivot. */
  x: number;
  y: number;
  /** Uniform scale around the pivot; 1 keeps the layer's authored size. */
  scale: number;
  /** True while the delayed motion window is running. */
  active: boolean;
  /** True once the motion window has finished (the final frame is held). */
  done: boolean;
};

export type LayerPlaybackState = MotionSample & { visible: boolean };

/** Pixel geometry of the visible image inside a cropped layer frame. */
export type CropFrame = {
  width: number;
  height: number;
  left: number;
  top: number;
};

const identity = (): MotionSample => ({
  angle: 0,
  x: 0,
  y: 0,
  scale: 1,
  active: false,
  done: false,
});

/**
 * Linear keyframe sampling. Values before the first key and after the last key
 * are held, so a sparse track still yields a stable pose.
 */
function sampleKeyframes<K extends { at: number; easing?: KeyframeEasing }, V>(
  keys: readonly K[],
  at: number,
  read: (key: K) => V,
  mix: (from: V, to: V, t: number) => V,
): V | undefined {
  if (keys.length === 0) return undefined;
  if (at <= keys[0].at) return read(keys[0]);
  const last = keys[keys.length - 1];
  if (at >= last.at) return read(last);
  for (let index = 1; index < keys.length; index += 1) {
    const right = keys[index];
    if (at > right.at) continue;
    const left = keys[index - 1];
    const span = right.at - left.at;
    const progress = span > 0 ? (at - left.at) / span : 1;
    return mix(read(left), read(right), evaluateEasing(left.easing, progress));
  }
  return read(last);
}

function sampleTranslationKeyframes(
  keys: Motion['translate'],
  at: number,
): { x: number; y: number } | undefined {
  if (!keys.length) return undefined;
  if (at <= keys[0].at) return { x: keys[0].x, y: keys[0].y };
  const last = keys[keys.length - 1];
  if (at >= last.at) return { x: last.x, y: last.y };
  for (let i = 0; i < keys.length - 1; i += 1) {
    const left = keys[i];
    const right = keys[i + 1];
    if (at < left.at || at > right.at) continue;
    const span = right.at - left.at;
    const progress = span > 0 ? (at - left.at) / span : 1;
    const eased = evaluateEasing(left.easing, progress, left.bezier);
    return (
      sampleSpatialSegment(left, right, eased) ?? {
        x: left.x + (right.x - left.x) * eased,
        y: left.y + (right.y - left.y) * eased,
      }
    );
  }
  return { x: last.x, y: last.y };
}

/**
 * Samples the delayed motion window, where `elapsed` is measured from the
 * moment the layer appears. Before delay the layer keeps its base pose; after
 * delay + duration the last sampled pose is held.
 */
export function sampleMotion(motion: Motion | null | undefined, elapsed: number): MotionSample {
  if (!motion || motion.enabled === false) return identity();
  const start = motion.delay;
  const end = motion.delay + motion.duration;
  if (!(elapsed >= start)) return identity();
  const local = Math.min(elapsed - start, motion.duration);
  const angle =
    sampleKeyframes(
      motion.rotation,
      local,
      (key) => key.angle,
      (from, to, t) => from + (to - from) * t,
    ) ?? 0;
  const translation = sampleTranslationKeyframes(motion.translate, local) ?? { x: 0, y: 0 };
  const scale =
    sampleKeyframes(
      motion.scale,
      local,
      (key) => key.value,
      (from, to, t) => from + (to - from) * t,
    ) ?? 1;
  return {
    angle,
    x: translation.x,
    y: translation.y,
    scale,
    active: elapsed >= start && elapsed < end,
    done: elapsed >= end,
  };
}

/**
 * Inserts or updates one position keyframe inside an enabled motion effect.
 * The keyframe time is local to the motion window and is sorted with existing
 * keys so sampling stays deterministic. A full track updates the nearest key
 * instead of silently exceeding the model limit.
 */
/**
 * Shared 1 ms keyframe upsert. Times are clamped to the motion window and
 * rounded to whole milliseconds, so typed values (2.375) survive save/reopen.
 * A keyframe already on the same millisecond is replaced; a full track swaps
 * out the nearest key instead of silently exceeding the model limit.
 */
function upsertMotionKeyframe<K extends { at: number }>(
  keys: readonly K[],
  motion: Motion,
  localAt: number,
  create: (at: number, existing?: K) => K,
): K[] {
  const clamped = Math.max(0, Math.min(motion.duration, Number.isFinite(localAt) ? localAt : 0));
  const at = Math.min(motion.duration, roundMilliseconds(clamped));
  const target = toMilliseconds(at);
  const next = keys.map((key) => ({ ...key }));
  const index = next.findIndex((key) => toMilliseconds(key.at) === target);
  if (index >= 0) next[index] = create(at, next[index]);
  else if (next.length < 64) next.push(create(at));
  else {
    let nearest = 0;
    for (let position = 1; position < next.length; position += 1)
      if (
        Math.abs(next[position].at - at) < Math.abs(next[nearest].at - at) ||
        (Math.abs(next[position].at - at) === Math.abs(next[nearest].at - at) &&
          next[position].at < next[nearest].at)
      )
        nearest = position;
    next[nearest] = create(at, next[nearest]);
  }
  next.sort((left, right) => left.at - right.at);
  return next;
}

export function setMotionTranslationAt(
  motion: Motion,
  localAt: number,
  x: number,
  y: number,
): Motion {
  return {
    ...motion,
    translate: upsertMotionKeyframe(motion.translate, motion, localAt, (at, existing) =>
      existing ? { ...existing, at, x, y } : { at, x, y },
    ),
  };
}

export function setMotionRotationAt(motion: Motion, localAt: number, angle: number): Motion {
  return {
    ...motion,
    rotation: upsertMotionKeyframe(motion.rotation, motion, localAt, (at) => ({ at, angle })),
  };
}

export function setMotionScaleAt(motion: Motion, localAt: number, value: number): Motion {
  return {
    ...motion,
    scale: upsertMotionKeyframe(motion.scale, motion, localAt, (at) => ({ at, value })),
  };
}

/**
 * Page second -> motion-local second of a layer, delay included. Returns null
 * when the page time is outside the motion window. Used by the keyframe UI so
 * 2.375 s on the page stays 2.375 s after the clip is moved to 5 s.
 */
export function motionLocalTimeAt(
  layer: Pick<Layer, 'appearAt' | 'motion'>,
  pageTime: number,
): number | null {
  const motion = layer.motion;
  if (!motion) return null;
  const local = pageTime - layer.appearAt - motion.delay;
  if (local < 0 || local > motion.duration + MILLISECOND / 2) return null;
  return Math.min(motion.duration, roundMilliseconds(local));
}

/** Motion-local second -> page second of a layer (inverse of motionLocalTimeAt). */
export function motionPageTime(
  layer: Pick<Layer, 'appearAt' | 'motion'>,
  localTime: number,
): number {
  return roundMilliseconds(layer.appearAt + (layer.motion?.delay ?? 0) + localTime);
}

/**
 * Playback visibility combines the authoring toggle, the clip enable switch and
 * the clip window. A disabled clip keeps its slot on the timeline but never
 * renders or plays.
 */
export function layerVisibleAt(layer: Layer, elapsed: number): boolean {
  if (!layer.visible || !layer.enabled || elapsed < layer.appearAt) return false;
  return layer.duration === null || elapsed < layer.appearAt + layer.duration;
}

/** Visibility including the owning object track's eye and explicit clip end. */
export function layerVisibleOnTrack(page: Page, layer: Layer, elapsed: number): boolean {
  const track = page.objectTracks.find((item) => item.id === layer.trackId);
  return (track ? track.visible : true) && layerVisibleAt(layer, elapsed);
}

export function layerPlaybackState(layer: Layer, elapsed: number): LayerPlaybackState {
  return {
    visible: layerVisibleAt(layer, elapsed),
    ...sampleMotion(layer.motion, elapsed - layer.appearAt),
  };
}

/** Fraction of the layer frame covered by the source crop, and the inner image offsets. */
export function layerCropFrame(layer: Pick<Layer, 'width' | 'height' | 'crop'>): CropFrame | null {
  const crop = layer.crop;
  if (!crop) return null;
  const width = layer.width / crop.width;
  const height = layer.height / crop.height;
  return { width, height, left: -crop.x * width, top: -crop.y * height };
}

export function trackStartSeconds(track: Track | null | undefined): number {
  return track?.startAt ?? 0;
}

/** Latest page-local second at which a layer's scene playback can finish. */
export function layerPlaybackEnd(layer: Layer): number {
  if (!layer.visible || !layer.enabled) return 0;
  return layerEffectEnd(layer);
}

function trackPlaybackEnd(project: Project, track: Track | null | undefined): number {
  if (!track) return 0;
  const duration = project.assets.find((asset) => asset.id === track.assetId)?.duration;
  return track.startAt + (typeof duration === 'number' && Number.isFinite(duration) ? duration : 0);
}

/**
 * Page-local completion time for the preview status. Looping audio is ambient
 * and intentionally does not finish a page; one-shot clips and scene motion do.
 * An authored minimum duration keeps the page running even without content.
 */
export function pagePlaybackDuration(project: Project, page: Page): number {
  let end = page.minimumDuration ?? 0;
  for (const layer of page.layers) {
    const track = page.objectTracks.find((item) => item.id === layer.trackId);
    if (track && !track.visible) continue;
    end = Math.max(end, layerPlaybackEnd(layer));
  }
  for (const clip of page.audioClips) {
    if (clip.loop || !audioClipPlayable(page, clip)) continue;
    end = Math.max(end, clip.startAt + clip.duration);
  }
  // Legacy fields are normally migrated on validation, but keep the fallback
  // so older in-memory pages still report a sensible duration.
  end = Math.max(end, trackPlaybackEnd(project, page.voice));
  return end;
}

/**
 * A disposable set of pending timers. The player creates one per page visit and
 * disposes it on navigation or unmount so delayed audio cannot start later.
 */
export class SoundSchedule {
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private closed = false;

  after(seconds: number, run: () => void): void {
    if (this.closed) return;
    const milliseconds = Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : 0);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.closed) run();
    }, milliseconds);
    this.timers.add(timer);
  }

  get pending(): number {
    return this.timers.size;
  }

  dispose(): void {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}
