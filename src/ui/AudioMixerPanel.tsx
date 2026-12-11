import { useEffect, useMemo, useRef } from 'react';
import type { AudioMeterSource } from '../player/audio-engine';
import type {
  Command,
  GlobalAudioChannel,
  Page,
  PageGlobalAudioOverride,
  Project,
} from '../core/project';
import { GLOBAL_AUDIO_CHANNELS, resolvePageGlobalAudio } from '../core/audio-effects';
import { DUCK_STOPS, GainValueInput, VerticalGainFader } from './AudioGainControl';
import {
  globalAudioConfigured,
  globalAudioCueId,
  globalAudioSourceText,
  focusAudioCue,
} from './TimelineGlobalAudio';
import { useGlobalChannelPreview } from './global-audio-preview';
import type { PagePlayback } from './usePagePlayback';
import { audioTrackLabel } from './timeline-scale';

const OVERRIDES: Array<{ value: PageGlobalAudioOverride; label: string }> = [
  { value: 'follow', label: '跟随' },
  { value: 'duck', label: '压低' },
  { value: 'ignore', label: '忽略' },
];

const CHANNEL_LABEL: Record<GlobalAudioChannel, string> = {
  bgm: '全局 BGM',
  ambience: '全局环境音',
};

const DEFAULT_DUCK_DB = -8;

function clampNumber(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** One peak meter node; the rAF loop writes the DOM attribute, never React state. */
function MixerMeter({
  label,
  register,
}: {
  label: string;
  register: (node: HTMLDivElement | null) => void;
}) {
  return (
    <div
      className="mixer-strip-meter"
      data-testid="mixer-meter"
      data-peak="0"
      role="meter"
      aria-label={label + ' 峰值电平'}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      ref={register}
    >
      <span className="mixer-strip-meter-fill" aria-hidden="true" />
    </div>
  );
}

/**
 * PR-style audio mixer for the registered `mixer` panel: global BGM/ambience
 * strips, one strip per local track and a read-only master meter. Fader drags
 * preview through the shared playback engine and commit one `track.patch`;
 * meters run from a single rAF while playing and clear when the clock stops.
 */
export function AudioMixerPanel({
  project,
  page,
  playback,
  onCommand,
}: {
  project: Project;
  page: Page;
  playback: PagePlayback;
  onCommand: (command: Command) => void | Promise<unknown>;
}) {
  const [preview, togglePreview] = useGlobalChannelPreview();
  const configured = globalAudioConfigured(project, page);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const meters = useRef(new Map<string, HTMLDivElement>());
  const overloadUntil = useRef(new WeakMap<HTMLDivElement, number>());

  const sources = useMemo(() => {
    const list: Array<{ key: string; source: AudioMeterSource }> = [];
    if (configured)
      for (const channel of GLOBAL_AUDIO_CHANNELS)
        list.push({ key: 'global:' + channel, source: { kind: 'global', channel } });
    for (const track of page.audioTracks)
      list.push({ key: 'track:' + track.id, source: { kind: 'track', trackId: track.id } });
    list.push({ key: 'master', source: { kind: 'master' } });
    return list;
  }, [configured, page.audioTracks]);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;

  function applyPeak(node: HTMLDivElement, peak: number, frameTime?: number) {
    node.dataset.peak = peak > 0 ? peak.toFixed(3) : '0';
    const db = peak > 0 ? 20 * Math.log10(peak) : -60;
    const level = clampNumber((db + 60) / 60, 0, 1) * 100;
    const accessible = String(Math.round(level));
    if (node.getAttribute('aria-valuenow') !== accessible)
      node.setAttribute('aria-valuenow', accessible);
    node.style.setProperty('--meter-level', level + '%');
    if (frameTime === undefined) overloadUntil.current.delete(node);
    else if (peak >= 1) overloadUntil.current.set(node, frameTime + 650);
    node.toggleAttribute(
      'data-overload',
      frameTime !== undefined && frameTime < (overloadUntil.current.get(node) ?? 0),
    );
  }

  useEffect(() => {
    const nodes = meters.current;
    const reset = () => {
      for (const node of nodes.values()) applyPeak(node, 0);
    };
    reset();
    if (!playbackRef.current.playing) return;
    let frame = 0;
    const tick = (now: number) => {
      const audio = playbackRef.current;
      for (const { key, source } of sourcesRef.current) {
        const node = nodes.get(key);
        if (node) applyPeak(node, audio.readMeter(source), now);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      reset();
    };
  }, [playback.playing]);

  function meterRef(key: string) {
    return (node: HTMLDivElement | null) => {
      if (node) meters.current.set(key, node);
      else meters.current.delete(key);
    };
  }

  function patchTrack(trackId: string, gainDb: number) {
    return onCommand({
      type: 'track.patch',
      pageId: page.id,
      group: 'audio',
      trackId,
      patch: { gainDb },
    });
  }

  return (
    <section className="page-mixer" data-testid="page-mixer-panel" aria-label="音轨混合器">
      <div className="mixer-strips">
        {configured &&
          GLOBAL_AUDIO_CHANNELS.map((channel) => {
            const resolution = resolvePageGlobalAudio(project, page.id, channel);
            const slot = resolution.slot;
            const override: PageGlobalAudioOverride = slot.override ?? 'follow';
            const duckDb = clampNumber(slot.duckDb ?? DEFAULT_DUCK_DB, -40, 0);
            const cueId = globalAudioCueId(resolution);
            const label = CHANNEL_LABEL[channel];
            return (
              <div
                className={'mixer-strip global ' + channel}
                data-testid="mixer-global-track"
                data-channel={channel}
                data-override={override}
                key={channel}
              >
                <div className="mixer-strip-title">
                  <span className={'mixer-strip-dot ' + channel} aria-hidden="true" />
                  <strong>{label}</strong>
                </div>
                <button
                  type="button"
                  className="mixer-monitor"
                  data-testid="mixer-global-monitor"
                  aria-label={label + ' 预览监听'}
                  aria-pressed={preview[channel]}
                  title={
                    preview[channel]
                      ? '预览时听' + label + '（仅本机试听，不改作品数据）'
                      : '预览时静音' + label + '（仅本机试听，不改作品数据）'
                  }
                  onClick={() => togglePreview(channel)}
                >
                  {preview[channel] ? '🔊' : '🔇'}
                </button>
                <button
                  type="button"
                  className="mixer-global-source"
                  disabled={!cueId}
                  title={
                    cueId
                      ? '在流程编排 → 音频视图中定位音频卡：' +
                        globalAudioSourceText(resolution, channel)
                      : globalAudioSourceText(resolution, channel)
                  }
                  onClick={() => cueId && focusAudioCue(cueId)}
                >
                  {globalAudioSourceText(resolution, channel)}
                </button>
                <label className="mixer-global-override-label">
                  <span>本页</span>
                  <select
                    className="mixer-global-override"
                    data-testid="mixer-global-override"
                    aria-label={label + ' 覆写'}
                    value={override}
                    onChange={(event) => {
                      const next = event.currentTarget.value as PageGlobalAudioOverride;
                      onCommand({
                        type: 'globalAudio.override',
                        pageId: page.id,
                        channel,
                        override: next,
                        ...(next === 'duck' ? { duckDb } : {}),
                      });
                    }}
                  >
                    {OVERRIDES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="mixer-strip-stage">
                  <VerticalGainFader
                    value={duckDb}
                    label={label + ' 压低分贝'}
                    testId="mixer-global-duck"
                    disabled={override !== 'duck'}
                    disabledReason="切换为「压低」后可调节"
                    stops={DUCK_STOPS}
                    step={1}
                    coarseStep={4}
                    onPreview={(db, completed) =>
                      playback.setGlobalDuckPreview?.(
                        channel,
                        db === null ? null : Math.round(clampNumber(db, -40, 0)),
                        completed
                          ? {
                              expected: Math.round(clampNumber(completed.expected, -40, 0)),
                              keepGain: completed.keepGain,
                            }
                          : undefined,
                      )
                    }
                    onCommit={(db) =>
                      onCommand({
                        type: 'globalAudio.override',
                        pageId: page.id,
                        channel,
                        override: 'duck',
                        duckDb: Math.round(clampNumber(db, -40, 0)),
                      })
                    }
                  />
                  <MixerMeter label={label} register={meterRef('global:' + channel)} />
                </div>
                <GainValueInput
                  value={duckDb}
                  label={label + ' 压低分贝输入'}
                  testId="mixer-global-duck-input"
                  className="mixer-gain-input"
                  minDb={-40}
                  maxDb={0}
                  title={label + ' 压低分贝（-40 ～ 0 dB）'}
                  disabled={override !== 'duck'}
                  onCommit={(db) =>
                    onCommand({
                      type: 'globalAudio.override',
                      pageId: page.id,
                      channel,
                      override: 'duck',
                      duckDb: Math.round(clampNumber(db, -40, 0)),
                    })
                  }
                />
              </div>
            );
          })}
        {page.audioTracks.map((track, index) => {
          const gainDb = track.gainDb ?? 0;
          const name = audioTrackLabel(index);
          const customName =
            track.name && track.name !== '音频' && track.name !== name ? track.name : null;
          return (
            <div
              className={'mixer-strip' + (track.locked ? ' locked' : '')}
              data-testid="mixer-track"
              data-track-id={track.id}
              data-gain-db={Math.round(gainDb * 10) / 10}
              key={track.id}
            >
              <div className="mixer-strip-title">
                {customName ? (
                  <>
                    <span className="mixer-strip-index">{name}</span>
                    <strong title={customName}>{customName}</strong>
                  </>
                ) : (
                  <strong title={name}>{name}</strong>
                )}
              </div>
              <div className="mixer-strip-toggles">
                <button
                  type="button"
                  className="mixer-strip-toggle"
                  aria-label={(track.muted ? '取消静音' : '静音') + '音频轨 ' + (index + 1)}
                  aria-pressed={track.muted === true}
                  title={track.muted ? '取消静音' : '静音整轨'}
                  onClick={() =>
                    onCommand({
                      type: 'track.patch',
                      pageId: page.id,
                      group: 'audio',
                      trackId: track.id,
                      patch: { muted: !track.muted },
                    })
                  }
                >
                  M
                </button>
                <button
                  type="button"
                  className="mixer-strip-toggle solo"
                  aria-label={(track.solo ? '关闭独奏' : '独奏') + '音频轨 ' + (index + 1)}
                  aria-pressed={track.solo === true}
                  title={track.solo ? '关闭独奏（仅该轨发声）' : '独奏该音频轨'}
                  onClick={() =>
                    onCommand({
                      type: 'track.patch',
                      pageId: page.id,
                      group: 'audio',
                      trackId: track.id,
                      patch: { solo: !track.solo },
                    })
                  }
                >
                  S
                </button>
                <button
                  type="button"
                  className="mixer-strip-toggle"
                  aria-label={(track.locked ? '解锁' : '锁定') + '音频轨 ' + (index + 1)}
                  aria-pressed={track.locked === true}
                  title={track.locked ? '解锁音频轨' : '锁定音频轨'}
                  onClick={() =>
                    onCommand({
                      type: 'track.patch',
                      pageId: page.id,
                      group: 'audio',
                      trackId: track.id,
                      patch: { locked: !track.locked },
                    })
                  }
                >
                  {track.locked ? '🔒' : '🔓'}
                </button>
              </div>
              <div className="mixer-strip-stage">
                <VerticalGainFader
                  value={gainDb}
                  label={name + ' 增益推子'}
                  testId="mixer-track-fader"
                  disabled={track.locked}
                  onPreview={(db, completed) =>
                    playback.setTrackGainPreview(track.id, db, completed)
                  }
                  onCommit={(db) => patchTrack(track.id, db)}
                />
                <MixerMeter label={name} register={meterRef('track:' + track.id)} />
              </div>
              <GainValueInput
                value={gainDb}
                label={name + ' 增益'}
                testId="mixer-track-gain-input"
                className="mixer-gain-input"
                disabled={track.locked}
                onCommit={(db) => patchTrack(track.id, db)}
              />
            </div>
          );
        })}
        <div className="mixer-strip master" data-testid="mixer-master">
          <div className="mixer-strip-title">
            <strong>主监听</strong>
          </div>
          <div className="mixer-strip-stage master-stage">
            <MixerMeter label="主监听" register={meterRef('master')} />
          </div>
          <span className="mixer-master-note">只读 · 限幅后</span>
        </div>
      </div>
    </section>
  );
}
