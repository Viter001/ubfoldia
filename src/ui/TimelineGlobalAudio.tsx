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
import type { GlobalChannelPreview } from './global-audio-preview';

/** Height of one compact audio row in the head and lane columns (base size). */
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

/** Pixel height the global rows occupy inside the shared audio scroller. */
export function globalAudioAreaHeight(
  project: Project,
  page: Page,
  expanded = globalAudioConfigured(project, page),
  rowHeight = GLOBAL_AUDIO_ROW_HEIGHT,
): number {
  const rows = expanded ? GLOBAL_AUDIO_CHANNELS.length : 1;
  return rows * rowHeight;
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
  channel,
  enabled,
  onChange,
}: {
  channel: GlobalAudioChannel;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const label = CHANNEL_LABEL[channel];
  return (
    <button
      type="button"
      className="timeline-global-listen"
      data-testid="timeline-global-preview"
      data-channel={channel}
      aria-label={enabled ? '预览时静音' + label : '预览时监听' + label}
      aria-pressed={enabled}
      title={
        enabled
          ? '预览时听' + label + '（仅本机试听，不改作品数据）'
          : '预览时静音' + label + '（仅本机试听，不改作品数据）'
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
  expanded,
  onToggleExpanded,
  rowHeight,
}: {
  project: Project;
  page: Page;
  channel: GlobalAudioChannel;
  onCommand: (command: Command) => void;
  previewEnabled: boolean;
  onPreviewEnabled: (enabled: boolean) => void;
  onFocusCue: (cueId: string) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  rowHeight: number;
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
  const compact = rowHeight < 32;
  function changeOverride(value: PageGlobalAudioOverride) {
    if (value === override) return;
    onCommand({
      type: 'globalAudio.override',
      pageId: page.id,
      channel,
      override: value,
      ...(value === 'duck' ? { duckDb } : {}),
    });
  }
  return (
    <div
      className={'timeline-head-row audio global ' + channel + (compact ? ' compact' : '')}
      style={{ height: rowHeight }}
      data-testid="timeline-global-audio-head"
      data-channel={channel}
      data-override={override}
    >
      <button
        type="button"
        className="timeline-global-name"
        disabled={!cueId}
        title={cueId ? '在流程编排 → 音频视图中定位这张音频卡' : '当前通道没有可定位的音频卡'}
        onClick={() => cueId && onFocusCue(cueId)}
      >
        {label}
      </button>
      <PreviewToggle channel={channel} enabled={previewEnabled} onChange={onPreviewEnabled} />
      <div className="timeline-global-overrides" role="group" aria-label={label + ' 单页覆写'}>
        {compact ? (
          <select
            className="timeline-global-override-select"
            aria-label={label + ' 单页覆写'}
            value={override}
            onChange={(event) =>
              changeOverride(event.currentTarget.value as PageGlobalAudioOverride)
            }
          >
            {OVERRIDES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        ) : (
          OVERRIDES.map((item) => (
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
              onClick={() => changeOverride(item.value)}
            >
              {item.label}
            </button>
          ))
        )}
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
      {channel === 'bgm' && (
        <button
          type="button"
          className="timeline-global-collapse"
          data-testid="timeline-global-audio-collapse-toggle"
          aria-expanded={expanded}
          aria-label="收起全局音轨"
          title="收起全局音轨（仅界面状态）"
          onClick={onToggleExpanded}
        >
          <span aria-hidden="true">▾</span>
        </button>
      )}
    </div>
  );
}

/**
 * Global BGM/ambience heads. They are the first two rows of the same audio
 * column and scroll together with the local tracks; an unbound book collapses
 * them into one lightweight row.
 */
export function TimelineGlobalAudioHeads({
  project,
  page,
  onCommand,
  preview,
  onTogglePreview,
  onFocusCue,
  expanded,
  onToggleExpanded,
  rowHeight,
}: {
  project: Project;
  page: Page;
  onCommand: (command: Command) => void;
  preview: GlobalChannelPreview;
  onTogglePreview: (channel: GlobalAudioChannel) => void;
  onFocusCue: (cueId: string) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  rowHeight: number;
}) {
  if (expanded)
    return (
      <>
        {GLOBAL_AUDIO_CHANNELS.map((channel) => (
          <GlobalAudioHead
            key={channel}
            project={project}
            page={page}
            channel={channel}
            onCommand={onCommand}
            previewEnabled={preview[channel]}
            onPreviewEnabled={() => onTogglePreview(channel)}
            onFocusCue={onFocusCue}
            expanded={expanded}
            onToggleExpanded={onToggleExpanded}
            rowHeight={rowHeight}
          />
        ))}
      </>
    );
  const configured = globalAudioConfigured(project, page);
  return (
    <div
      className="timeline-head-row audio global collapsed"
      style={{ height: rowHeight }}
      data-testid="timeline-global-audio-collapsed"
    >
      <button
        type="button"
        className="timeline-global-collapse wide"
        data-testid="timeline-global-audio-collapse-toggle"
        aria-expanded={false}
        title="展开全局 BGM 与环境音两行"
        onClick={onToggleExpanded}
      >
        <span className="timeline-global-caret" aria-hidden="true">
          ▸
        </span>
        <span className="timeline-global-name static">
          {configured ? '全局音轨' : '全局音轨（未绑定）'}
        </span>
      </button>
    </div>
  );
}

function GlobalAudioLane({
  project,
  page,
  channel,
  onFocusCue,
  rowHeight,
}: {
  project: Project;
  page: Page;
  channel: GlobalAudioChannel;
  onFocusCue: (cueId: string) => void;
  rowHeight: number;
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
      style={{ height: rowHeight }}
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

/** Right-side global audio lanes, leading the same scrollable audio rows. */
export function TimelineGlobalAudioLanes({
  project,
  page,
  onFocusCue,
  expanded,
  rowHeight,
}: {
  project: Project;
  page: Page;
  onFocusCue: (cueId: string) => void;
  expanded: boolean;
  rowHeight: number;
}) {
  if (expanded)
    return (
      <>
        {GLOBAL_AUDIO_CHANNELS.map((channel) => (
          <GlobalAudioLane
            key={channel}
            project={project}
            page={page}
            channel={channel}
            onFocusCue={onFocusCue}
            rowHeight={rowHeight}
          />
        ))}
      </>
    );
  const configured = globalAudioConfigured(project, page);
  return (
    <div
      className="timeline-global-lane collapsed"
      style={{ height: rowHeight }}
      data-testid="timeline-global-audio-lane"
    >
      <span className="timeline-global-source static">
        {configured ? '全局音轨（已收起）' : '无全局配乐'}
      </span>
      <span className="timeline-global-meta">
        {configured ? '点左侧行头展开' : '在流程音频视图新建卡片后同步'}
      </span>
    </div>
  );
}
