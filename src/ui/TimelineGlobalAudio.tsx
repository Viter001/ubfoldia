import { useEffect, useMemo, useState } from 'react';
import type {
  Command,
  GlobalAudioChannel,
  Page,
  PageGlobalAudioOverride,
  Project,
} from '../core/project';
import {
  GLOBAL_AUDIO_CHANNELS,
  resolvePageGlobalAudio,
  type GlobalAudioResolution,
} from '../core/audio-effects';

/** Height of one compact global-audio row; the lane and head use the same value. */
export const GLOBAL_AUDIO_ROW_HEIGHT = 34;

const CHANNEL_LABEL: Record<GlobalAudioChannel, string> = {
  bgm: '全局 BGM',
  ambience: '全局环境音',
};

const CHANNEL_ICON: Record<GlobalAudioChannel, string> = {
  bgm: '🎵',
  ambience: '🌧',
};

const OVERRIDES: Array<{ value: PageGlobalAudioOverride; label: string }> = [
  { value: 'follow', label: '跟随' },
  { value: 'duck', label: '压低' },
  { value: 'ignore', label: '忽略' },
];

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/**
 * Parses the duck-dB draft only on blur/Enter. A lone minus sign, an empty
 * field or any non-number keeps the previous value instead of collapsing to 0
 * mid-typing, and the result is clamped to the schema range.
 */
export function commitDuckDbDraft(draft: string, fallback: number): number {
  const text = draft.trim();
  const parsed = text ? Number(text) : Number.NaN;
  const base = Number.isFinite(fallback) ? fallback : -8;
  const value = Number.isFinite(parsed) ? parsed : base;
  return clamp(Math.round(value), -40, 0);
}

/** True once the project has cards or the page carries a global-audio slot. */
export function globalAudioConfigured(project: Project, page: Page): boolean {
  return (
    project.audioCues.length > 0 || Boolean(page.globalAudio?.bgm || page.globalAudio?.ambience)
  );
}

/** Pixel height reserved above the local audio tracks (one row when collapsed). */
export function globalAudioAreaHeight(project: Project, page: Page): number {
  return (
    (globalAudioConfigured(project, page) ? GLOBAL_AUDIO_CHANNELS.length : 1) *
    GLOBAL_AUDIO_ROW_HEIGHT
  );
}

/** UI copy for the effective source of one channel (direct/inherited/ambiguous/none). */
export function globalAudioSourceText(
  resolution: GlobalAudioResolution,
  channel: GlobalAudioChannel,
): string {
  if (resolution.kind === 'direct') {
    const cue = resolution.cue;
    return cue.mode === 'stop'
      ? '🔇 ' + cue.name + ' · 淡出停止'
      : CHANNEL_ICON[channel] + ' ' + cue.name + ' · 来自流程音频卡';
  }
  if (resolution.kind === 'inherited') {
    return (
      (resolution.cue.mode === 'stop' ? '🔇' : CHANNEL_ICON[channel]) +
      ' ' +
      resolution.cue.name +
      ' · 沿用自《' +
      resolution.fromPageName +
      '》'
    );
  }
  if (resolution.kind === 'ambiguous') {
    const names = resolution.candidates.map((candidate) => candidate.cue.name).join(' / ');
    return '多分支汇合：' + names + ' · 播放时按实际来路续播';
  }
  if (resolution.slot.override === 'ignore') return '🔇 本页忽略全局音频';
  return '无全局配乐';
}

/** Cue a click on the source label should focus, if there is one. */
export function globalAudioCueId(resolution: GlobalAudioResolution): string | null {
  if (resolution.kind === 'direct' || resolution.kind === 'inherited') {
    return resolution.cue.id;
  }
  if (resolution.kind === 'ambiguous') return resolution.candidates[0]?.cue.id ?? null;
  return null;
}

/** Cross-view jump contract consumed by the flow workspace's audio view. */
export function focusAudioCue(cueId: string): void {
  if (!cueId || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<string>('studio:focus-audio-cue', { detail: cueId }));
}

function overrideText(override: PageGlobalAudioOverride, duckDb: number): string {
  if (override === 'ignore') return '本页忽略';
  if (override === 'duck') return '压低 ' + duckDb.toFixed(0) + ' dB';
  return '跟随';
}

function PreviewToggle({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="timeline-global-listen"
      data-testid="timeline-global-preview"
      aria-label={enabled ? '预览时静音全局音频' : '预览时监听全局音频'}
      aria-pressed={!enabled}
      title={
        enabled
          ? '预览时听全局音频（仅本机试听，不改作品数据）'
          : '预览时静音全局音频（仅本机试听，不改作品数据）'
      }
      onClick={() => onChange(!enabled)}
    >
      {enabled ? '🔊' : '🔇'}
    </button>
  );
}

function DuckInput({
  value,
  label,
  onCommit,
}: {
  value: number;
  label: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  function commit() {
    const next = commitDuckDbDraft(draft, value);
    setDraft(String(next));
    if (next !== value) onCommit(next);
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      className="timeline-global-duck"
      value={draft}
      aria-label={label}
      title="压低分贝（-40 ～ 0 dB）"
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

function GlobalAudioHead({
  project,
  page,
  channel,
  onCommand,
  previewEnabled,
  onPreviewEnabled,
  onFocusCue,
}: {
  project: Project;
  page: Page;
  channel: GlobalAudioChannel;
  onCommand: (command: Command) => void;
  previewEnabled: boolean;
  onPreviewEnabled: (enabled: boolean) => void;
  onFocusCue: (cueId: string) => void;
}) {
  const resolution = useMemo(
    () => resolvePageGlobalAudio(project, page.id, channel),
    [project, page.id, channel],
  );
  const slot = resolution.slot;
  const override: PageGlobalAudioOverride = slot.override ?? 'follow';
  const duckDb = clamp(slot.duckDb ?? -8, -40, 0);
  const cueId = globalAudioCueId(resolution);
  const label = CHANNEL_LABEL[channel];
  return (
    <div
      className="timeline-head-row audio global"
      style={{ height: GLOBAL_AUDIO_ROW_HEIGHT }}
      data-testid="timeline-global-audio-head"
      data-channel={channel}
      data-override={override}
    >
      <div className="timeline-global-title-row">
        <span className={'timeline-global-dot ' + channel} aria-hidden="true" />
        <button
          type="button"
          className="timeline-global-name"
          disabled={!cueId}
          title={cueId ? '在流程编排 → 音频视图中定位这张音频卡' : '当前通道没有可定位的音频卡'}
          onClick={() => cueId && onFocusCue(cueId)}
        >
          {label}
        </button>
        <PreviewToggle enabled={previewEnabled} onChange={onPreviewEnabled} />
      </div>
      <div className="timeline-global-overrides" role="group" aria-label={label + ' 单页覆写'}>
        {OVERRIDES.map((item) => (
          <button
            type="button"
            key={item.value}
            aria-label={label + ' ' + item.label}
            aria-pressed={override === item.value}
            title={
              item.value === 'duck'
                ? '本页压低 ' + duckDb.toFixed(0) + ' dB'
                : item.value === 'ignore'
                  ? '本页忽略全局音频'
                  : '跟随上一页/音频卡'
            }
            onClick={() => {
              if (item.value === override) return;
              onCommand({
                type: 'globalAudio.override',
                pageId: page.id,
                channel,
                override: item.value,
                ...(item.value === 'duck' ? { duckDb } : {}),
              });
            }}
          >
            {item.label}
          </button>
        ))}
        {override === 'duck' && (
          <DuckInput
            value={duckDb}
            label={label + ' 压低分贝'}
            onCommit={(value) =>
              onCommand({
                type: 'globalAudio.override',
                pageId: page.id,
                channel,
                override: 'duck',
                duckDb: value,
              })
            }
          />
        )}
      </div>
    </div>
  );
}

/** Left-side heads for the global BGM/ambience rows, fixed above local tracks. */
export function TimelineGlobalAudioHeads({
  project,
  page,
  onCommand,
  previewEnabled,
  onPreviewEnabled,
  onFocusCue,
}: {
  project: Project;
  page: Page;
  onCommand: (command: Command) => void;
  previewEnabled: boolean;
  onPreviewEnabled: (enabled: boolean) => void;
  onFocusCue: (cueId: string) => void;
}) {
  const configured = globalAudioConfigured(project, page);
  return (
    <div
      className="timeline-global-heads"
      data-testid="timeline-global-audio-heads"
      style={{ height: globalAudioAreaHeight(project, page) }}
    >
      {configured ? (
        GLOBAL_AUDIO_CHANNELS.map((channel) => (
          <GlobalAudioHead
            key={channel}
            project={project}
            page={page}
            channel={channel}
            onCommand={onCommand}
            previewEnabled={previewEnabled}
            onPreviewEnabled={onPreviewEnabled}
            onFocusCue={onFocusCue}
          />
        ))
      ) : (
        <div
          className="timeline-head-row audio global collapsed"
          style={{ height: GLOBAL_AUDIO_ROW_HEIGHT }}
          data-testid="timeline-global-audio-collapsed"
        >
          <span className="timeline-global-dot" aria-hidden="true" />
          <span className="timeline-global-name static">全局音频</span>
          <span className="timeline-global-empty">未配置</span>
          <PreviewToggle enabled={previewEnabled} onChange={onPreviewEnabled} />
        </div>
      )}
    </div>
  );
}

function GlobalAudioLane({
  project,
  page,
  channel,
  onFocusCue,
}: {
  project: Project;
  page: Page;
  channel: GlobalAudioChannel;
  onFocusCue: (cueId: string) => void;
}) {
  const resolution = useMemo(
    () => resolvePageGlobalAudio(project, page.id, channel),
    [project, page.id, channel],
  );
  const cueId = globalAudioCueId(resolution);
  const slot = resolution.slot;
  const override: PageGlobalAudioOverride = slot.override ?? 'follow';
  const duckDb = clamp(slot.duckDb ?? -8, -40, 0);
  const meta = [
    resolution.kind === 'direct' || resolution.kind === 'inherited'
      ? resolution.cue.mode === 'stop'
        ? '淡出停止'
        : Number(resolution.cue.volumeDb).toFixed(1) + ' dB'
      : null,
    overrideText(override, duckDb),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      className={'timeline-global-lane ' + channel}
      style={{ height: GLOBAL_AUDIO_ROW_HEIGHT }}
      data-testid="timeline-global-audio-lane"
      data-channel={channel}
      data-cue-id={cueId ?? undefined}
    >
      <button
        type="button"
        className="timeline-global-source"
        disabled={!cueId}
        title={
          cueId
            ? '在流程编排 → 音频视图中定位音频卡：' + globalAudioSourceText(resolution, channel)
            : globalAudioSourceText(resolution, channel)
        }
        onClick={() => cueId && onFocusCue(cueId)}
      >
        {globalAudioSourceText(resolution, channel)}
      </button>
      <span className="timeline-global-meta">{meta}</span>
    </div>
  );
}

/** Right-side global audio lanes, fixed above the scrollable local audio rows. */
export function TimelineGlobalAudioLanes({
  project,
  page,
  onFocusCue,
}: {
  project: Project;
  page: Page;
  onFocusCue: (cueId: string) => void;
}) {
  const configured = globalAudioConfigured(project, page);
  return (
    <div
      className="timeline-global-lanes"
      data-testid="timeline-global-audio-lanes"
      style={{ height: globalAudioAreaHeight(project, page) }}
    >
      {configured ? (
        GLOBAL_AUDIO_CHANNELS.map((channel) => (
          <GlobalAudioLane
            key={channel}
            project={project}
            page={page}
            channel={channel}
            onFocusCue={onFocusCue}
          />
        ))
      ) : (
        <div
          className="timeline-global-lane collapsed"
          style={{ height: GLOBAL_AUDIO_ROW_HEIGHT }}
          data-testid="timeline-global-audio-lane"
        >
          <span className="timeline-global-source static">无全局配乐</span>
          <span className="timeline-global-meta">在流程音频视图新建卡片后同步</span>
        </div>
      )}
    </div>
  );
}
