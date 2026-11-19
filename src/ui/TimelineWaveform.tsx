import { useEffect, useState } from 'react';
import { assetURL } from './api';
import type { Project } from '../core/project';

const decoded = new Map<string, Promise<number[]>>();

export function waveform(project: Project, assetId: string): Promise<number[]> {
  const key = project.id + ':' + assetId;
  let pending = decoded.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(assetURL(project, assetId));
      if (!response.ok) throw new Error('音频素材不可读取');
      const context = new AudioContext();
      try {
        const buffer = await context.decodeAudioData(await response.arrayBuffer());
        const channel = buffer.getChannelData(0);
        const bars = 72;
        const peaks: number[] = [];
        for (let index = 0; index < bars; index += 1) {
          const start = Math.floor((index * channel.length) / bars);
          const end = Math.max(start + 1, Math.floor(((index + 1) * channel.length) / bars));
          let peak = 0;
          for (let sample = start; sample < end; sample += 1)
            peak = Math.max(peak, Math.abs(channel[sample]));
          peaks.push(peak);
        }
        return peaks;
      } finally {
        await context.close();
      }
    })().catch((error) => {
      decoded.delete(key);
      throw error;
    });
    decoded.set(key, pending);
  }
  return pending;
}

export function TimelineWaveform({ project, assetId }: { project: Project; assetId: string }) {
  const [peaks, setPeaks] = useState<number[]>([]);
  useEffect(() => {
    let active = true;
    void waveform(project, assetId)
      .then((value) => {
        if (active) setPeaks(value);
      })
      .catch(() => {
        if (active) setPeaks([]);
      });
    return () => {
      active = false;
    };
  }, [project, assetId]);
  if (!peaks.length) return null;
  const width = 1000,
    height = 36,
    gap = 2,
    barWidth = (width - gap * (peaks.length - 1)) / peaks.length;
  return (
    <svg
      className="timeline-waveform"
      viewBox={'0 0 ' + width + ' ' + height}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {peaks.map((peak, index) => {
        const barHeight = Math.max(1, peak * (height - 2));
        return (
          <rect
            key={index}
            x={index * (barWidth + gap)}
            y={(height - barHeight) / 2}
            width={barWidth}
            height={barHeight}
            rx="1"
          />
        );
      })}
    </svg>
  );
}
