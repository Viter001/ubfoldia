import { uid } from './ids';
import { evaluateEasing } from './effects';
import { PAGE_TIME_LIMIT, TIME_EPSILON, roundMilliseconds } from './timeline-model';
import type {
  AudioClip,
  AudioCue,
  AudioFade,
  AudioFadeCurve,
  AudioKeyframe,
  GlobalAudioChannel,
  PageGlobalAudioSlot,
  Project,
} from './project';

/**
 * Audio effects model for clips and the cross-page global audio channels.
 *
 * Everything here is pure and deterministic so the editor preview, the player
 * clock and the export runtime all read the same numbers. Clip keyframes use
 * page-local seconds (design 3.3); the command layer shifts them by the move
 * delta whenever a clip start changes, so curves stay attached to the content,
 * and splitting only partitions the keys at the cut.
 */

/** Minimum duration of either piece produced by `audio.split` (seconds). */
export const MIN_AUDIO_SPLIT_SECONDS = 0.05;
/** Gain floor; -60 dB is treated as silence and `null` in the model. */
export const MIN_AUDIO_GAIN_DB = -60;
/** Gain ceiling accepted by the schema and the sampler (+15 dB is about 5.62x). */
export const MAX_AUDIO_GAIN_DB = 15;

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** Clamps a decibel value to the supported -60 .. +15 range. */
export function clampAudioDb(db: number): number {
  const value = finite(db);
  return clamp(value, MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB);
}

/**
 * Decibel -> linear gain. `null`, -Infinity and anything at or below -60 dB is
 * silence (0); +15 dB is about 5.62. Values above +15 are clamped.
 */
export function dbToGain(db: number | null | undefined): number {
  if (db === null || db === undefined) return 0;
  if (!Number.isFinite(db))
    return db === Number.POSITIVE_INFINITY ? dbToGain(MAX_AUDIO_GAIN_DB) : 0;
  if (db <= MIN_AUDIO_GAIN_DB) return 0;
  return Math.pow(10, clampAudioDb(db) / 20);
}

/**
 * Linear gain -> decibels. Volumes at or below 0.001 count as silence and return
 * `null`; the result is clamped to the schema range.
 */
export function gainToDb(volume: number | null | undefined): number | null {
  if (volume === null || volume === undefined) return null;
  const value = finite(volume);
  if (value <= 0.001) return null;
  return clampAudioDb(20 * Math.log10(value));
}

/**
 * Fade envelope gain. `progress` is 0..1 across the fade; fade-in ramps 0 -> 1
 * and fade-out ramps 1 -> 0. `equal-power` is a quarter sine/cosine pair, which
 * keeps the perceived loudness constant when a fade crosses another source.
 */
export function fadeCurveGain(curve: AudioFadeCurve, progress: number, kind: 'in' | 'out'): number {
  const p = clamp(finite(progress), 0, 1);
  if (curve === 'linear') return kind === 'in' ? p : 1 - p;
  return kind === 'in' ? Math.sin((p * Math.PI) / 2) : Math.cos((p * Math.PI) / 2);
}

/**
 * Page-local second of one clip keyframe. Keys are stored in page-local seconds
 * (design 3.3), so the helper stays a rounding normalizer; the clip argument is
 * kept for call-site compatibility.
 */
export function audioKeyframePageTime(_clip: AudioClip, key: AudioKeyframe): number {
  return roundMilliseconds(key.time);
}

/** Samples one ascending keyframe track; values outside the last key are held. */
function sampleAudioKeyframes(
  keys: readonly AudioKeyframe[] | undefined,
  localTime: number,
  fallback: number,
): number {
  if (!keys || keys.length === 0) return fallback;
  const at = finite(localTime);
  if (at <= keys[0].time) return keys[0].value;
  const last = keys[keys.length - 1];
  if (at >= last.time) return last.value;
  for (let index = 1; index < keys.length; index += 1) {
    const right = keys[index];
    if (at > right.time) continue;
    const left = keys[index - 1];
    const span = right.time - left.time;
    const progress = span > 0 ? (at - left.time) / span : 1;
    const eased = evaluateEasing(left.easing, progress, left.bezier);
    return left.value + (right.value - left.value) * eased;
  }
  return last.value;
}

/** One sampled frame of an audio clip's gain and pan. */
export type SampledAudioClip = {
  /** Page second minus the clip start (negative before the clip); fades use this. */
  localTime: number;
  /** True while the page clock sits inside `[startAt, startAt + duration]`. */
  inRange: boolean;
  /** Static or keyframed gain in dB; `null` means -Infinity (silent). */
  baseGainDb: number | null;
  /** Linear value of `baseGainDb` before fades and the track fader. */
  baseGain: number;
  /** Fade in/out envelope (0..1), already multiplied when both overlap. */
  fadeGain: number;
  /** Final linear gain including the optional track fader; 0 outside the clip. */
  gain: number;
  /** Effective decibels of `gain`; `null` when silent. */
  gainDb: number | null;
  /** Stereo balance in -1 (left) .. 0 (center) .. +1 (right). */
  pan: number;
};

/**
 * Samples one clip at a page-local second.
 *
 * Gain = (keyframed volume when enabled and authored, else `gainDb`, else the
 * legacy `volume`) x fade-in x fade-out x optional track fader. Pan uses the
 * keyframed track when enabled, else the static `pan`. Keyframes are page-local
 * seconds (design 3.3); fades stay clip-relative. Outside the clip the reported
 * gain is 0 so a scheduler can safely ask for any page time.
 */
export function sampleAudioClip(
  clip: AudioClip,
  pageTime: number,
  options: { trackGainDb?: number | null; maxPreFadeGain?: number } = {},
): SampledAudioClip {
  const localTime = finite(pageTime) - clip.startAt;
  const duration = Math.max(0, finite(clip.duration));
  const inRange =
    localTime >= -TIME_EPSILON && (clip.untilPageExit || localTime <= duration + TIME_EPSILON);
  const effects = clip.audioEffects;
  const volumeEnabled = effects?.volumeEnabled !== false;

  const pageSecond = finite(pageTime);
  let baseGainDb: number | null;
  if (!volumeEnabled) baseGainDb = 0;
  else if (clip.gainDb === null) baseGainDb = null;
  else if (effects?.gainKeyframes?.length) {
    baseGainDb = clampAudioDb(sampleAudioKeyframes(effects.gainKeyframes, pageSecond, 0));
  } else if (clip.gainDb !== undefined) {
    baseGainDb = clip.gainDb === null ? null : clampAudioDb(clip.gainDb);
  } else {
    baseGainDb = gainToDb(clip.volume);
  }
  const baseGain = dbToGain(baseGainDb);

  let fadeGain = 1;
  const fadeInDuration = clamp(finite(clip.fadeIn?.duration ?? 0), 0, duration);
  if (fadeInDuration > 0) {
    const progress = clamp(localTime / fadeInDuration, 0, 1);
    fadeGain *= fadeCurveGain(clip.fadeIn?.curve ?? 'equal-power', progress, 'in');
  }
  const fadeOutDuration = clamp(finite(clip.fadeOut?.duration ?? 0), 0, duration);
  if (fadeOutDuration > 0) {
    const start = duration - fadeOutDuration;
    const progress = clamp((localTime - start) / fadeOutDuration, 0, 1);
    fadeGain *= fadeCurveGain(clip.fadeOut?.curve ?? 'equal-power', progress, 'out');
  }

  const trackGain =
    options.trackGainDb === undefined || options.trackGainDb === null
      ? 1
      : dbToGain(options.trackGainDb);
  const preFade =
    options.maxPreFadeGain !== undefined
      ? Math.min(options.maxPreFadeGain, baseGain * trackGain)
      : baseGain * trackGain;
  const gain = inRange ? Math.max(0, preFade * fadeGain) : 0;

  let pan = effects?.panEnabled === false ? 0 : (clip.pan ?? 0);
  if (effects?.panEnabled !== false && effects?.panKeyframes?.length) {
    pan = sampleAudioKeyframes(effects.panKeyframes, pageSecond, pan);
  }

  return {
    localTime,
    inRange,
    baseGainDb,
    baseGain,
    fadeGain,
    gain,
    gainDb: gain <= 0.001 ? null : clampAudioDb(20 * Math.log10(gain)),
    pan: clamp(finite(pan), -1, 1),
  };
}

/** True when `at` leaves at least `MIN_AUDIO_SPLIT_SECONDS` on both sides. */
export function canSplitAudioClip(clip: AudioClip, at: number): boolean {
  if (!Number.isFinite(at)) return false;
  const start = clip.startAt;
  const end = start + clip.duration;
  return (
    at - start >= MIN_AUDIO_SPLIT_SECONDS - TIME_EPSILON &&
    end - at >= MIN_AUDIO_SPLIT_SECONDS - TIME_EPSILON
  );
}

function clampFade(fade: AudioFade | undefined, duration: number): AudioFade | undefined {
  if (!fade) return undefined;
  return { ...fade, duration: clamp(finite(fade.duration), 0, Math.max(0, duration)) };
}

type SplitKeyframeTracks = {
  left: AudioKeyframe[];
  right: AudioKeyframe[];
};

/**
 * Partitions one keyframe track at page time `cut` and, when the track is
 * animated, inserts the sampled value on both sides so the audible curve stays
 * continuous. Keys already carry page times, so neither side is re-based.
 */
function splitKeyframeTrack(
  keys: readonly AudioKeyframe[] | undefined,
  cut: number,
): SplitKeyframeTracks {
  const source = keys ?? [];
  if (source.length === 0) return { left: [], right: [] };
  const cutAt = roundMilliseconds(cut);
  const cutValue = sampleAudioKeyframes(source, cutAt, source[0].value);
  const preceding =
    [...source].reverse().find((key) => key.time <= cutAt + TIME_EPSILON) ?? source[0];
  const boundary = {
    time: cutAt,
    value: cutValue,
    easing: preceding.easing,
    ...(preceding.bezier
      ? { bezier: [...preceding.bezier] as [number, number, number, number] }
      : {}),
  };
  const left: AudioKeyframe[] = [];
  const right: AudioKeyframe[] = [];
  for (const key of source) {
    if (key.time <= cutAt + TIME_EPSILON) left.push({ ...key, time: roundMilliseconds(key.time) });
    if (key.time >= cutAt - TIME_EPSILON) right.push({ ...key, time: roundMilliseconds(key.time) });
  }
  const hasLeftAtCut = left.some((key) => Math.abs(key.time - cutAt) <= TIME_EPSILON);
  if (!hasLeftAtCut && left.length < 64) left.push({ ...boundary });
  const hasRightAtCut = right.some((key) => Math.abs(key.time - cutAt) <= TIME_EPSILON);
  if (!hasRightAtCut && right.length < 64) right.unshift({ ...boundary });
  left.sort((a, b) => a.time - b.time);
  right.sort((a, b) => a.time - b.time);
  return { left, right };
}

function splitAudioEffects(
  clip: AudioClip,
  cut: number,
): { left?: AudioClip['audioEffects']; right?: AudioClip['audioEffects'] } {
  const effects = clip.audioEffects;
  if (!effects) return {};
  const gained = splitKeyframeTrack(effects.gainKeyframes, cut);
  const panned = splitKeyframeTrack(effects.panKeyframes, cut);
  return {
    left: {
      ...effects,
      ...(gained.left.length ? { gainKeyframes: gained.left } : {}),
      ...(panned.left.length ? { panKeyframes: panned.left } : {}),
    },
    right: {
      ...effects,
      ...(gained.right.length ? { gainKeyframes: gained.right } : {}),
      ...(panned.right.length ? { panKeyframes: panned.right } : {}),
    },
  };
}

/**
 * Splits one audio clip at a page-local second into a left piece (keeping the
 * clip id) and a fresh right piece. Fades stay on the side they belong to (the
 * cut itself is hard), keyframes are partitioned by the cut, the right source
 * offset advances by the consumed span (wrapped for looped clips) and timeline
 * groups are dissolved because the two halves move independently afterwards.
 *
 * Throws `Error('INVALID_SPLIT')` when the cut is too close to either end.
 */
export function splitAudioClip(
  clip: AudioClip,
  at: number,
  options: { assetDuration?: number } = {},
): { left: AudioClip; right: AudioClip } {
  const cut = roundMilliseconds(at);
  if (!canSplitAudioClip(clip, cut)) throw Error('INVALID_SPLIT');
  const cutLocal = roundMilliseconds(cut - clip.startAt);
  const leftDuration = cutLocal;
  const rightDuration = roundMilliseconds(clip.duration - cutLocal);
  const keyframes = splitAudioEffects(clip, cut);

  const sourceShift = cutLocal;
  let rightOffset = roundMilliseconds(clip.offset + sourceShift);
  const assetDuration = options.assetDuration;
  if (clip.loop && assetDuration && assetDuration > 0) {
    rightOffset = roundMilliseconds(rightOffset % assetDuration);
  }
  rightOffset = roundMilliseconds(clamp(rightOffset, 0, PAGE_TIME_LIMIT));

  const left: AudioClip = {
    ...clip,
    duration: leftDuration,
    ...(keyframes.left ? { audioEffects: keyframes.left } : {}),
    fadeIn: clampFade(clip.fadeIn, leftDuration),
    fadeOut: undefined,
    groupId: null,
  } as AudioClip;
  if (left.fadeIn === undefined) delete left.fadeIn;
  delete left.fadeOut;

  const right: AudioClip = {
    ...clip,
    id: uid(),
    startAt: cut,
    duration: rightDuration,
    offset: rightOffset,
    ...(keyframes.right ? { audioEffects: keyframes.right } : {}),
    fadeIn: undefined,
    fadeOut: clampFade(clip.fadeOut, rightDuration),
    groupId: null,
  } as AudioClip;
  delete right.fadeIn;
  if (right.fadeOut === undefined) delete right.fadeOut;
  delete right.legacyCue;
  delete left.untilPageExit;

  return { left, right };
}

/** One distinct global audio card reachable through a different upstream branch. */
export type GlobalAudioCandidate = {
  cue: AudioCue;
  fromPageId: string;
  fromPageName: string;
};

/** Result of resolving the global audio card that should sound on one page. */
export type GlobalAudioResolution =
  | { kind: 'direct'; cue: AudioCue; slot: PageGlobalAudioSlot }
  | {
      kind: 'inherited';
      cue: AudioCue;
      fromPageId: string;
      fromPageName: string;
      slot: PageGlobalAudioSlot;
    }
  | { kind: 'ambiguous'; candidates: GlobalAudioCandidate[]; slot: PageGlobalAudioSlot }
  | { kind: 'none'; slot: PageGlobalAudioSlot };

const CHANNELS: GlobalAudioChannel[] = ['bgm', 'ambience'];

/**
 * Resolves the global audio source of one page and channel (design 4.2).
 *
 * 1. An explicit `cueId` on the page wins (`direct`).
 * 2. Otherwise the page graph is walked backwards along `exits` (cycle safe,
 *    stopping each branch at its nearest assignment). Upstream pages with an explicit
 *    binding decide: one distinct card -> `inherited`, several -> `ambiguous`.
 * 3. No upstream binding -> `none`.
 *
 * The returned `slot` always belongs to the queried page so the caller can read
 * its `override` / `duckDb`.
 */
export function resolvePageGlobalAudio(
  project: Project,
  pageId: string,
  channel: GlobalAudioChannel,
): GlobalAudioResolution {
  const page = project.pages.find((item) => item.id === pageId);
  const slot: PageGlobalAudioSlot = page?.globalAudio?.[channel] ?? {};
  if (!page) return { kind: 'none', slot };

  // An ignored page silences the channel by design, so neither its explicit card
  // nor an upstream card may surface here. It also cuts the reverse walk: the
  // page would not carry the inherited card forward.
  if (slot.override === 'ignore') return { kind: 'none', slot };

  const cues = new Map(project.audioCues.map((cue) => [cue.id, cue]));
  const directId = slot.cueId;
  if (directId) {
    const cue = cues.get(directId);
    if (cue && cue.channel === channel) return { kind: 'direct', cue, slot };
  }

  // Reverse edges: page -> target means the target page can be entered from it.
  const predecessors = new Map<string, string[]>();
  for (const candidate of project.pages) {
    for (const exit of candidate.exits) {
      if (!exit.target) continue;
      const list = predecessors.get(exit.target) ?? [];
      list.push(candidate.id);
      predecessors.set(exit.target, list);
    }
  }
  const order = new Map(project.pages.map((item, index) => [item.id, index]));
  const byId = new Map(project.pages.map((item) => [item.id, item]));
  const visited = new Set<string>([pageId]);
  const queue = [pageId];
  const candidates: GlobalAudioCandidate[] = [];
  const seenCues = new Set<string>();
  for (let index = 0; index < queue.length; index++) {
    for (const id of predecessors.get(queue[index]) ?? []) {
      if (visited.has(id)) continue;
      visited.add(id);
      const previous = byId.get(id)!;
      const previousSlot = previous.globalAudio?.[channel];
      // A deliberately ignored upstream page ends its branch: the reader fades
      // out there, so its own upstream card must not be reported as inherited.
      if (previousSlot?.override === 'ignore') continue;
      const cue = cues.get(previousSlot?.cueId ?? '');
      if (!cue) {
        queue.push(id);
        continue;
      }
      if (!seenCues.has(cue.id)) {
        seenCues.add(cue.id);
        candidates.push({ cue, fromPageId: id, fromPageName: previous.name });
      }
    }
  }
  candidates.sort((a, b) => order.get(a.fromPageId)! - order.get(b.fromPageId)!);
  if (candidates.length === 1) return { kind: 'inherited', ...candidates[0], slot };
  if (candidates.length > 1) return { kind: 'ambiguous', candidates, slot };
  return { kind: 'none', slot };
}

/** Channels exposed by the model, in display order. */
export { CHANNELS as GLOBAL_AUDIO_CHANNELS };
