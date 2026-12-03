import type { Project } from '../core/project';
import { assetURL } from './api';

/**
 * Lightweight audio waveform decoding for the page timeline.
 *
 * Peaks are normalized absolute amplitudes (0..1, one value per display bar),
 * decoded off the main render path and cached per project + asset. A failed read
 * or decode is not cached so the next mount (or retry) can try again; callers
 * render a clean centre line while the promise is pending or after a failure.
 */
export const DEFAULT_WAVEFORM_PEAKS = 72;

const peakCache = new Map<string, Promise<number[]>>();

type AudioContextConstructor = typeof AudioContext;

function audioContextConstructor(): AudioContextConstructor | null {
  const scope = globalThis as typeof globalThis & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function assertPeakCount(count: number): number {
  return clamp(Math.round(Number.isFinite(count) ? count : DEFAULT_WAVEFORM_PEAKS), 1, 4096);
}

/** Reduces a decoded buffer to one peak per bar without touching the DOM. */
export function peaksFromAudioBuffer(
  buffer: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'getChannelData'>,
  count = DEFAULT_WAVEFORM_PEAKS,
): number[] {
  const bars = assertPeakCount(count);
  const channels = Math.max(1, Number(buffer.numberOfChannels) || 1);
  const first = buffer.getChannelData(0);
  const length = Math.max(0, Number(buffer.length) || first?.length || 0);
  if (!length) return new Array(bars).fill(0);
  const step = Math.max(1, Math.ceil(length / bars));
  // A display peak samples at most 512 frames per bar, including on hour-long files.
  const stride = Math.max(1, Math.ceil(step / 512));
  const samples: Float32Array[] = [];
  for (let channel = 0; channel < channels; channel += 1) {
    const data = buffer.getChannelData(channel);
    if (data) samples.push(data);
  }
  const peaks = new Array<number>(bars).fill(0);
  for (let bar = 0; bar < bars; bar += 1) {
    const start = bar * step;
    if (start >= length) break;
    const end = Math.min(length, start + step);
    let peak = 0;
    for (const data of samples) {
      for (let index = start; index < end; index += stride) {
        const value = Math.abs(data[index] ?? 0);
        if (value > peak) peak = value;
      }
    }
    peaks[bar] = peak > 1 ? 1 : peak;
  }
  return peaks;
}

async function decodeWaveform(project: Project, assetId: string, count: number): Promise<number[]> {
  const response = await fetch(assetURL(project, assetId));
  if (!response.ok) throw Error('音频素材不可读取');
  const AudioCtor = audioContextConstructor();
  if (!AudioCtor) throw Error('当前环境不支持音频解码');
  const data = await response.arrayBuffer();
  const context = new AudioCtor();
  try {
    const buffer = await context.decodeAudioData(data);
    return peaksFromAudioBuffer(buffer, count);
  } finally {
    try {
      await context.close();
    } catch {
      // Closing is best effort; a failed close must not hide decoded peaks.
    }
  }
}

/**
 * Loads (and caches) the waveform peaks for one audio asset. The same pending
 * or successful promise is returned for repeated calls, while failures are
 * evicted so a later attempt gets a fresh read.
 */
export function loadAudioWaveform(
  project: Project,
  assetId: string,
  count = DEFAULT_WAVEFORM_PEAKS,
): Promise<number[]> {
  const bars = assertPeakCount(count);
  const key = project.id + ':' + assetId + ':' + bars;
  const cached = peakCache.get(key);
  if (cached) return cached;
  const pending = decodeWaveform(project, assetId, bars);
  peakCache.set(key, pending);
  void pending.catch(() => {
    if (peakCache.get(key) === pending) peakCache.delete(key);
  });
  return pending;
}

/** Backward-compatible name used by the timeline waveform component. */
export const waveform = loadAudioWaveform;

/**
 * Crops a cached peak array to the visible source span of one clip. A finite
 * asset duration lets a trimmed clip show only the part it actually plays;
 * unknown durations keep the full peak set.
 */
export function sliceAudioWaveform(
  peaks: readonly number[],
  offset = 0,
  duration?: number,
  assetDuration?: number,
): number[] {
  if (!peaks.length) return [];
  const source = Number(assetDuration);
  const startAt = Number(offset);
  const length = Number(duration);
  if (
    !Number.isFinite(source) ||
    source <= 0 ||
    !Number.isFinite(startAt) ||
    !Number.isFinite(length) ||
    length <= 0
  ) {
    return [...peaks];
  }
  const from = clamp(Math.floor((startAt / source) * peaks.length), 0, peaks.length - 1);
  const end = clamp(
    Math.ceil(((startAt + length) / source) * peaks.length),
    from + 1,
    peaks.length,
  );
  return peaks.slice(from, end);
}

/** Testing/assembly helper: drop every cached decode. */
export function clearAudioWaveformCache(): void {
  peakCache.clear();
}
