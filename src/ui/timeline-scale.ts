import type { Layer, Page, Project } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/timeline-model';
import { pageExtent } from '../core/timeline-model';

export const MIN_EXTENT_SECONDS = 6;
export const RANGE_BAR_HEIGHT = 26;
export const RULER_HEIGHT = 28;
export const DIVIDER_HEIGHT = 7;

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function finite(value: number, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

export function roundTime(value: number, step = 0.001) {
  return Math.round(value / step) * step;
}

/** Millisecond-precise seconds for labels; whole seconds stay short ("5s"). */
export function formatSeconds(value: number) {
  const rounded = Math.round(finite(value) * 1000) / 1000;
  return rounded + 's';
}

export function formatTimecode(value: number) {
  const totalMs = Math.max(0, Math.round(finite(value) * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return (
    [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':') +
    '.' +
    String(ms).padStart(3, '0')
  );
}

export function parseTimecode(value: string) {
  const input = value.trim();
  if (/^\d+(\.\d{1,3})?$/.test(input)) return Number(input);
  const match = input.match(/^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!match) return null;
  return (
    Number(match[1]) * 3600 +
    Number(match[2]) * 60 +
    Number(match[3]) +
    Number((match[4] ?? '').padEnd(3, '0')) / 1000
  );
}

export function percent(value: number) {
  return Math.round(finite(value) * 1000) / 10;
}

/**
 * Major label step. 88 px keeps "4s"-style labels apart and, at the default
 * fit-to-page zoom, lands on one label per second with four 200 ms short lines
 * between them (the design sample is five equal divisions).
 */
export function chooseTickStep(pxPerSecond: number) {
  for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300])
    if (step * pxPerSecond >= 88) return step;
  return 600;
}

export function buildTimelineTicks(start: number, end: number, pxPerSecond: number) {
  const tickStep = chooseTickStep(pxPerSecond);
  const ticks: number[] = [];
  for (let index = Math.ceil(start / tickStep); index * tickStep <= end + 1e-9; index += 1) {
    ticks.push(index * tickStep);
  }
  const minorStep = tickStep / 5;
  const minorTicks: number[] = [];
  if (minorStep * pxPerSecond >= 7) {
    for (let index = Math.ceil(start / minorStep); index * minorStep <= end + 1e-9; index += 1) {
      if (index % 5 !== 0) minorTicks.push(index * minorStep);
    }
  }
  return { tickStep, ticks, minorTicks };
}

export function trackLabel(count: number, index: number) {
  return '对象 ' + (count - index);
}

export function audioTrackLabel(index: number) {
  return '音频 ' + (index + 1);
}

export function timelineExtent(project: Project, page: Page) {
  let end = pageExtent(page, page.minimumDuration ?? MIN_EXTENT_SECONDS);
  for (const track of [page.music, page.voice]) {
    if (!track) continue;
    const duration = project.assets.find((asset) => asset.id === track.assetId)?.duration;
    end = Math.max(end, track.startAt + (typeof duration === 'number' ? duration : 3));
  }
  return Math.min(PAGE_TIME_LIMIT, page.minimumDuration ? end : Math.ceil(end * 2) / 2);
}

export type KeyframeMark = {
  kind: 'rotation' | 'translate' | 'scale';
  at: number;
  label: string;
  title: string;
};

export function keyframeMarks(layer: Layer): KeyframeMark[] {
  if (!layer.motion) return [];
  const marks: KeyframeMark[] = [];
  for (const key of layer.motion.rotation) {
    marks.push({
      kind: 'rotation',
      at: layer.appearAt + layer.motion.delay + key.at,
      label: '旋转关键帧 ' + formatSeconds(layer.appearAt + layer.motion.delay + key.at),
      title: '旋转 ' + key.angle + '° @ ' + formatSeconds(key.at),
    });
  }
  for (const key of layer.motion.translate) {
    marks.push({
      kind: 'translate',
      at: layer.appearAt + layer.motion.delay + key.at,
      label: '位置关键帧 ' + formatSeconds(layer.appearAt + layer.motion.delay + key.at),
      title: '位置 ' + key.x + ', ' + key.y + ' @ ' + formatSeconds(key.at),
    });
  }
  for (const key of layer.motion.scale) {
    marks.push({
      kind: 'scale',
      at: layer.appearAt + layer.motion.delay + key.at,
      label: '缩放关键帧 ' + formatSeconds(layer.appearAt + layer.motion.delay + key.at),
      title: '缩放 ' + Math.round(key.value * 100) + '% @ ' + formatSeconds(key.at),
    });
  }
  return marks;
}
