import React, { useEffect, useRef, useState } from 'react';
import type { Project, Page, Layer } from '../core/project';
import { sampleLayerEffects } from '../core/effects';
import {
  layerPlaybackEnd,
  layerVisibleOnTrack,
  pagePlaybackDuration,
  SoundSchedule,
} from '../core/timeline';
export type ResolveAsset = (project: Project, id: string) => string;
export function Scene({
  resolveAssetUrl,
  project,
  page,
  onSelect,
  selected,
  editing = false,
  onMove,
  missing,
  elapsed,
  clipToPage = true,
  draft = null,
  scaleOverride,
  onLayerPointerDown,
  onLayerDoubleClick,
  onBackgroundPointerDown,
}: {
  resolveAssetUrl: ResolveAsset;
  project: Project;
  page: Page;
  animate?: boolean;
  onSelect?: (id: string) => void;
  selected?: string;
  editing?: boolean;
  onMove?: (id: string, patch: Partial<Layer>) => void;
  missing?: string[];
  /** Page-local playback seconds. Omit in the editor to keep the static pose. */
  elapsed?: number;
  /** Keep pixels clipped to the page rectangle (true for Player, false for editor pasteboard). */
  clipToPage?: boolean;
  /** Optional live 60fps drag draft applied to one layer without mutating the project. */
  draft?: { id: string; patch: Partial<Layer> } | null;
  /** Optional explicit scale provided by a zoomed PageCanvas viewport. */
  scaleOverride?: number;
  /** Delegated layer pointerdown handler when hosted inside PageCanvas. */
  onLayerPointerDown?: (event: React.PointerEvent, layer: Layer) => void;
  /** Delegated double-click handler (e.g. entering image crop mode in PageCanvas). */
  onLayerDoubleClick?: (event: React.MouseEvent, layer: Layer) => void;
  /** Delegated background pointerdown handler when hosted inside PageCanvas. */
  onBackgroundPointerDown?: (event: React.PointerEvent) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [measuredScale, setMeasuredScale] = useState(1);
  const scale = scaleOverride ?? measuredScale;
  const managedOverlay = Boolean(onLayerPointerDown);
  const [drag, setDrag] = useState<{
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const missingIds = new Set([...(missing ?? []), ...failed]);
  const lost = (id?: string) =>
    !id || !project.assets.some((a) => a.id === id) || missingIds.has(id);
  useEffect(() => {
    if (scaleOverride !== undefined) return;
    const el = container.current;
    if (!el) return;
    const o = new ResizeObserver(() =>
      setMeasuredScale(Math.min(el.clientWidth / project.width, el.clientHeight / project.height)),
    );
    o.observe(el);
    return () => o.disconnect();
  }, [project.width, project.height, scaleOverride]);
  function pointer(e: React.PointerEvent, l: Layer, resize = false) {
    if (!editing) return;
    e.stopPropagation();
    onSelect?.(l.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    const sx = e.clientX,
      sy = e.clientY;
    let patch: Partial<Layer> = {};
    const target = e.currentTarget;
    const move = (event: Event) => {
      const ev = event as PointerEvent;
      const dx = (ev.clientX - sx) / scale,
        dy = (ev.clientY - sy) / scale;
      patch = resize
        ? { width: Math.max(20, l.width + dx), height: Math.max(20, l.height + dy) }
        : { x: l.x + dx, y: l.y + dy };
      setDrag({ ...l, ...patch });
    };
    const finish = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', cancel);
      setDrag(null);
      if (Object.keys(patch).length) onMove?.(l.id, patch);
    };
    const cancel = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', cancel);
      setDrag(null);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', cancel);
  }
  const playback = elapsed !== undefined;
  const sceneNode = (
    <div
      className={'scene' + (clipToPage ? '' : ' scene-unclipped')}
      style={{
        width: project.width,
        height: project.height,
        transform: 'scale(' + scale + ')',
        background: page.background,
        overflow: clipToPage ? 'hidden' : 'visible',
      }}
      onPointerDown={(event) => {
        if (onBackgroundPointerDown) onBackgroundPointerDown(event);
        else onSelect?.('');
      }}
    >
      {page.layers.map((original) => {
        const track = page.objectTracks.find((item) => item.id === original.trackId);
        const trackVisible = track ? track.visible : true;
        const visible = playback
          ? layerVisibleOnTrack(page, original, elapsed)
          : original.visible && trackVisible;
        if (!visible) return null;
        const l =
          draft?.id === original.id
            ? { ...original, ...draft.patch }
            : drag?.id === original.id
              ? { ...original, ...drag }
              : original;
        const sampled = sampleLayerEffects(l, playback ? elapsed : l.appearAt);
        const transformParts: string[] = [];
        if (playback && (sampled.x !== 0 || sampled.y !== 0))
          transformParts.push('translate(' + sampled.x + 'px, ' + sampled.y + 'px)');
        if (sampled.angle !== 0) transformParts.push('rotate(' + sampled.angle + 'deg)');
        if (sampled.scaleX !== 1 || sampled.scaleY !== 1)
          transformParts.push(
            sampled.scaleX === sampled.scaleY
              ? 'scale(' + sampled.scaleX + ')'
              : 'scale(' + sampled.scaleX + ', ' + sampled.scaleY + ')',
          );
        const transform = transformParts.length ? transformParts.join(' ') : undefined;
        const cropFrame = l.type === 'image' ? sampled.cropFrame : null;
        const effectiveOpacity = playback ? sampled.effectiveOpacity : sampled.opacity;
        return (
          <div
            key={l.id}
            data-layer={l.id}
            className={
              'layer ' +
              (editing ? 'editable' : '') +
              ' ' +
              (selected === l.id ? 'selected' : '') +
              (managedOverlay ? ' managed-overlay' : '')
            }
            onPointerDown={(e) => {
              if (onLayerPointerDown) onLayerPointerDown(e, original);
              else pointer(e, l);
            }}
            onDoubleClick={(e) => onLayerDoubleClick?.(e, original)}
            style={{
              left: l.x,
              top: l.y,
              width: l.width,
              height: l.height,
              fontSize: l.fontSize,
              color: l.color,
              textAlign: l.align,
              opacity: effectiveOpacity < 1 || l.opacity !== null ? effectiveOpacity : undefined,
              transformOrigin: l.pivot.x * 100 + '% ' + l.pivot.y * 100 + '%',
              transform,
            }}
          >
            {l.type === 'image' ? (
              lost(l.assetId) ? (
                <div className="scene-missing" title="图片文件缺失，请在图层列表中选择替换">
                  <span>图片缺失</span>
                  <small>请替换素材</small>
                </div>
              ) : cropFrame ? (
                <div
                  data-crop="true"
                  style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}
                >
                  <img
                    src={resolveAssetUrl(project, l.assetId!)}
                    draggable={false}
                    alt={l.name}
                    style={{
                      position: 'absolute',
                      width: cropFrame.width,
                      height: cropFrame.height,
                      left: cropFrame.left,
                      top: cropFrame.top,
                      maxWidth: 'none',
                    }}
                    onError={() => {
                      const id = l.assetId;
                      if (id) setFailed((f) => (f.includes(id) ? f : [...f, id]));
                    }}
                  />
                </div>
              ) : (
                <img
                  src={resolveAssetUrl(project, l.assetId!)}
                  draggable={false}
                  alt={l.name}
                  onError={() => {
                    const id = l.assetId;
                    if (id) setFailed((f) => (f.includes(id) ? f : [...f, id]));
                  }}
                />
              )
            ) : (
              <div className="text-content">{l.text}</div>
            )}
            {editing && !managedOverlay && selected === l.id && (
              <button
                className="resize-handle"
                aria-label="调整图层大小"
                onPointerDown={(e) => pointer(e, l, true)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
  if (scaleOverride !== undefined) return sceneNode;
  return (
    <div className="scene-fit" ref={container}>
      <div
        className="scene-space"
        style={{ width: project.width * scale, height: project.height * scale }}
      >
        {sceneNode}
      </div>
    </div>
  );
}
export function Player({
  snapshot,
  startId,
  headerAction,
  notice,
  resolveAssetUrl,
  reader = false,
  missing,
}: {
  snapshot: Project;
  startId: string;
  headerAction?: React.ReactNode;
  notice?: string;
  resolveAssetUrl: ResolveAsset;
  reader?: boolean;
  missing?: string[];
}) {
  const [muted, setMuted] = useState(false);
  const mutedNow = useRef(false);
  const [pageId, setPageId] = useState(startId),
    [entry, setEntry] = useState(0),
    [nextId, setNextId] = useState<string | null>(null),
    [elapsed, setElapsed] = useState(0),
    [finished, setFinished] = useState(false),
    [error, setError] = useState('');
  const busy = useRef(false),
    transitionTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    clock = useRef<number | null>(null),
    schedule = useRef<SoundSchedule | null>(null);
  const audio = useRef<HTMLAudioElement[]>([]);
  const page = snapshot.pages.find((p) => p.id === pageId)!;

  function clearAudio() {
    audio.current.forEach((a) => {
      a.pause();
      a.currentTime = 0;
      a.removeAttribute('src');
      a.load();
    });
    audio.current = [];
  }
  /** Stops current sound and cancels delayed starts; used on navigation and unmount. */
  function stop() {
    schedule.current?.dispose();
    schedule.current = null;
    clearAudio();
  }

  useEffect(() => {
    if (nextId) return;
    let cancelled = false;
    setError('');
    const bag = new SoundSchedule();
    schedule.current = bag;
    const audible = new Set(
      page.audioTracks.filter((track) => !track.muted).map((track) => track.id),
    );
    const clips = page.audioClips.filter(
      (clip) => clip.enabled !== false && (!clip.trackId || audible.has(clip.trackId)),
    );
    for (const clip of clips) {
      const asset = snapshot.assets.find((item) => item.id === clip.assetId);
      if (!asset) continue;
      const start = () => {
        if (cancelled) return;
        const a = new Audio(resolveAssetUrl(snapshot, clip.assetId));
        a.muted = mutedNow.current;
        a.loop = clip.loop;
        a.volume = clip.volume;
        if (clip.offset > 0) a.currentTime = clip.offset;
        audio.current.push(a);
        a.play().catch(() => {
          if (!cancelled) setError('部分音频无法播放，请检查素材。');
        });
        if (!clip.untilPageExit) bag.after(clip.duration, () => a.pause());
      };
      if (clip.startAt > 0) bag.after(clip.startAt, start);
      else start();
    }
    return () => {
      cancelled = true;
      if (schedule.current === bag) schedule.current = null;
      bag.dispose();
      clearAudio();
    };
  }, [pageId, entry, nextId, snapshot, page, resolveAssetUrl]); // Drive only the scene window; delayed audio is handled by SoundSchedule.
  useEffect(() => {
    if (nextId) return;
    if (clock.current !== null) cancelAnimationFrame(clock.current);
    clock.current = null;
    setElapsed(0);
    const sceneEnd = page.layers.reduce((end, layer) => Math.max(end, layerPlaybackEnd(layer)), 0);
    if (sceneEnd <= 0) return;
    let frame = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const seconds = Math.max(0, (now - started) / 1000);
      setElapsed(seconds);
      if (seconds < sceneEnd + 0.02) {
        frame = requestAnimationFrame(tick);
        clock.current = frame;
      } else clock.current = null;
    };
    frame = requestAnimationFrame(tick);
    clock.current = frame;
    return () => cancelAnimationFrame(frame);
  }, [pageId, entry, nextId, page]);

  // The page stays on screen when playback finishes; only the status changes.
  useEffect(() => {
    if (nextId) return;
    setFinished(false);
    const total = pagePlaybackDuration(snapshot, page);
    if (total <= 0) return;
    const timer = setTimeout(() => setFinished(true), total * 1000);
    return () => clearTimeout(timer);
  }, [pageId, entry, nextId, snapshot, page]);

  useEffect(
    () => () => {
      if (transitionTimer.current) clearTimeout(transitionTimer.current);
      if (clock.current !== null) cancelAnimationFrame(clock.current);
      stop();
    },
    [],
  );
  function navigate(id: string) {
    if (busy.current) return;
    const target = snapshot.pages.find((p) => p.id === id);
    if (!target) return;
    busy.current = true;
    stop();
    const finish = () => {
      transitionTimer.current = null;
      setElapsed(0);
      setFinished(false);
      setPageId(id);
      setEntry((x) => x + 1);
      setNextId(null);
      busy.current = false;
    };
    if (target.transition.type === 'fade') {
      setNextId(id);
      transitionTimer.current = setTimeout(finish, target.transition.duration * 1000);
    } else finish();
  }
  const next = snapshot.pages.find((p) => p.id === nextId);
  return (
    <div className="player">
      <header>
        <div>
          {!reader && <span className="eyebrow">阅读预览</span>}
          <strong>{snapshot.name}</strong>
          <span className="muted"> / {page.name}</span>
        </div>
        {reader && (
          <button
            type="button"
            aria-pressed={muted}
            onClick={() => {
              mutedNow.current = !muted;
              for (const element of audio.current) element.muted = !muted;
              setMuted(!muted);
            }}
          >
            {muted ? '取消静音' : '静音'}
          </button>
        )}
        {headerAction}
      </header>
      {notice && <div className="notice">{notice}</div>}
      <div className="player-stage">
        <div className="player-scene" key={pageId + ':' + entry}>
          <Scene
            resolveAssetUrl={resolveAssetUrl}
            project={snapshot}
            page={page}
            animate={!next}
            elapsed={elapsed}
            missing={missing}
          />
        </div>
        {next && (
          <div
            className="player-scene incoming"
            style={{ animationDuration: next.transition.duration + 's' }}
          >
            <Scene
              resolveAssetUrl={resolveAssetUrl}
              project={snapshot}
              page={next}
              elapsed={0}
              missing={missing}
            />
          </div>
        )}
      </div>
      <footer>
        <span className="muted">
          {error || (finished ? '本页播放完毕 · 停留在此页' : '选择一个方向，让故事继续')}
        </span>
        <div className="choices">
          {page.exits.length ? (
            page.exits.map((e) => (
              <button
                key={e.id}
                disabled={!!nextId || !e.target}
                title={!e.target ? '此出口尚未连接目标页面' : ''}
                onClick={() => e.target && navigate(e.target)}
              >
                {e.label || '继续'}
                {!e.target ? ' · 未连接' : ''}
              </button>
            ))
          ) : (
            <>
              <span>本次阅读结束</span>
              <button
                disabled={!snapshot.startPageId || !!nextId}
                onClick={() => snapshot.startPageId && navigate(snapshot.startPageId)}
              >
                从头开始
              </button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
