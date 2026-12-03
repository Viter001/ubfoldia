import { useEffect, useRef, useState } from 'react';
import type { Project } from '../core/project';
import { loadAudioWaveform, sliceAudioWaveform } from './audio-waveform';

export { loadAudioWaveform as waveform } from './audio-waveform';

/**
 * Clip waveform. Decoding is asynchronous and cached per asset; until it is
 * ready (or if reading/decoding fails) a quiet centre line is shown so the clip
 * never blocks the timeline or collapses to an empty box.
 */
export function TimelineWaveform({
  project,
  assetId,
  offset = 0,
  duration,
  assetDuration,
}: {
  project: Project;
  assetId: string;
  /** Clip source offset in seconds. */
  offset?: number;
  /** Clip duration in seconds (crops the visible source span). */
  duration?: number;
  /** Full source asset duration, used to place the crop. */
  assetDuration?: number;
}) {
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [failed, setFailed] = useState(false);
  const loadedAsset = useRef(assetId);
  useEffect(() => {
    let active = true;
    // A project update should not flash an already decoded waveform back to the
    // midline; only a genuinely different asset starts a fresh loading state.
    if (loadedAsset.current !== assetId) setPeaks(null);
    loadedAsset.current = assetId;
    setFailed(false);
    loadAudioWaveform(project, assetId)
      .then((value) => {
        if (active) setPeaks(value);
      })
      .catch(() => {
        if (active) {
          setPeaks([]);
          setFailed(true);
        }
      });
    return () => {
      active = false;
    };
    // A project update (relink/refresh) may make a previously failed read succeed;
    // successful decodes are served from the shared cache without refetching.
  }, [project, assetId]);
  const shown =
    peaks && peaks.length ? sliceAudioWaveform(peaks, offset, duration, assetDuration) : [];
  if (!shown.length) {
    return (
      <svg
        className={'timeline-waveform fallback' + (failed ? ' failed' : '')}
        data-testid="timeline-waveform"
        data-state={failed ? 'failed' : 'loading'}
        viewBox="0 0 1000 36"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <line x1="0" y1="18" x2="1000" y2="18" />
      </svg>
    );
  }
  const width = 1000;
  const height = 36;
  const gap = 2;
  const barWidth = (width - gap * (shown.length - 1)) / shown.length;
  return (
    <svg
      className="timeline-waveform"
      data-testid="timeline-waveform"
      data-state="ready"
      viewBox={'0 0 ' + width + ' ' + height}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {shown.map((peak, index) => {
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
