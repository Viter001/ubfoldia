import type { AudioClip, Layer } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/timeline-model';
import { MIN_AUDIO_SPLIT_SECONDS } from '../core/audio-effects';
import { Field } from './RibbonControls';
import { clamp, finite, roundTime } from './timeline-scale';

export type LayerPatch = Partial<Omit<Layer, 'id' | 'type'>>;

export function AudioClipControls({
  clip,
  trackName,
  assetName,
  muted,
  locked,
  onPatch,
  onRemove,
  hideVolume,
  onPlay,
  onStop,
}: {
  clip: AudioClip;
  trackName: string;
  assetName: string;
  muted: boolean;
  locked: boolean;
  onPatch: (patch: Partial<AudioClip>) => void;
  onRemove: () => void;
  hideVolume?: boolean;
  onPlay?: (assetId: string) => void;
  onStop?: () => void;
}) {
  return (
    <div className="timeline-controls-body" data-testid="timeline-audio-controls">
      <div className="timeline-controls-title">
        <strong title={assetName}>{assetName}</strong>
        <span>
          {trackName}
          {muted ? ' · 已静音' : ''}
        </span>
      </div>
      <Field
        label="起点（秒）"
        type="number"
        min={0}
        max={PAGE_TIME_LIMIT}
        step={0.05}
        value={clip.startAt}
        disabled={locked}
        onChange={(value) =>
          onPatch({ startAt: clamp(roundTime(finite(Number(value)), 0.001), 0, PAGE_TIME_LIMIT) })
        }
      />
      <Field
        label="片段时长（秒）"
        type="number"
        min={MIN_AUDIO_SPLIT_SECONDS}
        max={PAGE_TIME_LIMIT}
        step={0.05}
        value={clip.duration}
        disabled={locked}
        onChange={(value) =>
          onPatch({
            duration: clamp(
              roundTime(finite(Number(value)), 0.001),
              MIN_AUDIO_SPLIT_SECONDS,
              PAGE_TIME_LIMIT,
            ),
          })
        }
      />
      <Field
        label="源内偏移（秒）"
        type="number"
        min={0}
        max={PAGE_TIME_LIMIT}
        step={0.05}
        value={clip.offset}
        disabled={locked}
        onChange={(value) =>
          onPatch({ offset: clamp(roundTime(finite(Number(value)), 0.001), 0, PAGE_TIME_LIMIT) })
        }
      />
      {!hideVolume && (
        <Field
          label="音量 0—1"
          type="number"
          min={0}
          max={1}
          step={0.05}
          value={clip.volume}
          onChange={(value) => onPatch({ volume: clamp(finite(Number(value), 0.8), 0, 1) })}
        />
      )}
      <label className="checkbox">
        <input
          type="checkbox"
          checked={clip.loop}
          onChange={(event) => onPatch({ loop: event.target.checked })}
        />
        逐片循环
      </label>
      <div className="row">
        <button type="button" disabled={!onPlay} onClick={() => onPlay?.(clip.assetId)}>
          试听
        </button>
        <button type="button" disabled={!onStop} onClick={onStop}>
          停止
        </button>
      </div>
      <button type="button" className="danger full" disabled={locked} onClick={onRemove}>
        移除片段
      </button>
      {locked && <p className="help">所在音频轨已锁定，先解锁才能移动、裁剪或删除片段。</p>}
    </div>
  );
}
