import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, Page, Layer } from '../core/project';
import { sampleLayerEffects, type SampledLayerEffects } from '../core/effects';
import { layerVisibleOnTrack, pagePlaybackDuration } from '../core/timeline';
import { AudioPlaybackEngine } from './audio-engine';
import {
  applyMutations,
  changeVariable,
  createInteractionSession,
  hasInteractiveProgress,
  hotspotIsActive,
  nextDialogueBeat,
  resolveNavigation,
  runInteractionEvent,
  visibleChoices,
  type InteractionSession,
  type RuntimeEffect,
} from '../core/interaction-runtime';
import { LiveTextRenderer, type LiveTextEditorSlot } from './LiveTextRenderer';
import { InteractionDebugger } from './InteractionDebugger';
import { dialogueStyleFor } from '../core/dialogue';
import { DialogueOverlay, dialogueChoiceStyle } from './DialogueOverlay';
export type ResolveAsset = (project: Project, id: string) => string;

/**
 * Page-local second the reader clock must keep sampling. The shared real page
 * length covers minimum duration, audio that outlives the layers and open-ended
 * enter/exit presets; authored markers keep their old reach so none regress.
 */
export function sceneClockEnd(project: Project, page: Page): number {
  const markerEnd = page.markers.reduce((end, marker) => Math.max(end, marker.at), 0);
  return Math.max(pagePlaybackDuration(project, page), markerEnd);
}

/**
 * Compose the sampled base pose with the enter/exit delta (page-space offset,
 * additive angle and multiplied scale). The editor selection frame keeps using
 * the raw base pose, so handles never drift with the animation.
 */
export function composeLayerEnterExit(
  layer: Layer,
  sampled: SampledLayerEffects,
): SampledLayerEffects {
  const enterExit = sampled.enterExit;
  if (
    !enterExit ||
    (enterExit.dx === 0 && enterExit.dy === 0 && enterExit.scale === 1 && enterExit.angle === 0)
  )
    return sampled;
  return {
    ...sampled,
    x: sampled.x + enterExit.dx,
    y: sampled.y + enterExit.dy,
    angle: sampled.angle + enterExit.angle,
    scaleX: sampled.scaleX * enterExit.scale,
    scaleY: sampled.scaleY * enterExit.scale,
  };
}

/**
 * The one CSS transform string shared by the scene layer and the layer-bound
 * hotspot. Mirror switches stay a signed scale so the authored values keep
 * their positive semantics.
 */
export function layerVisualTransform(
  layer: Pick<Layer, 'flipX' | 'flipY'>,
  sampled: Pick<SampledLayerEffects, 'x' | 'y' | 'angle' | 'scaleX' | 'scaleY'>,
  allowTranslate = true,
): string | undefined {
  const scaleX = sampled.scaleX * (layer.flipX ? -1 : 1);
  const scaleY = sampled.scaleY * (layer.flipY ? -1 : 1);
  const parts: string[] = [];
  if (allowTranslate && (sampled.x !== 0 || sampled.y !== 0))
    parts.push('translate(' + sampled.x + 'px, ' + sampled.y + 'px)');
  if (sampled.angle !== 0) parts.push('rotate(' + sampled.angle + 'deg)');
  if (scaleX !== 1 || scaleY !== 1)
    parts.push(
      scaleX === scaleY ? 'scale(' + scaleX + ')' : 'scale(' + scaleX + ', ' + scaleY + ')',
    );
  return parts.length ? parts.join(' ') : undefined;
}

/** CSS clip-path: inset(top right bottom left) from the preset percentages. */
export function layerClipPath(
  clipInset: readonly [number, number, number, number] | null,
): string | undefined {
  if (!clipInset) return undefined;
  const [top, right, bottom, left] = clipInset;
  return 'inset(' + top + '% ' + right + '% ' + bottom + '% ' + left + '%)';
}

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
  drafts = null,
  scaleOverride,
  onLayerPointerDown,
  onLayerDoubleClick,
  onBackgroundPointerDown,
  overlay,
  onStageClick,
  layerVisibility,
  textEditor,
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
  /**
   * Optional multi-layer draft for a page-canvas group drag. Readers and the
   * interaction design surface keep passing a single draft or none at all.
   */
  drafts?: ReadonlyArray<{ id: string; patch: Partial<Layer> }> | null;
  /** Optional explicit scale provided by a zoomed PageCanvas viewport. */
  scaleOverride?: number;
  overlay?: React.ReactNode;
  onStageClick?: React.MouseEventHandler<HTMLDivElement>;
  /** Runtime interaction overrides for layer visibility (overrides both layer.visible and timeline window). */
  layerVisibility?: Record<string, boolean>;
  /** Delegated layer pointerdown handler when hosted inside PageCanvas. */
  onLayerPointerDown?: (event: React.PointerEvent, layer: Layer) => void;
  /** Delegated double-click handler (e.g. entering image crop mode in PageCanvas). */
  onLayerDoubleClick?: (event: React.MouseEvent, layer: Layer) => void;
  /** Delegated background pointerdown handler when hosted inside PageCanvas. */
  onBackgroundPointerDown?: (event: React.PointerEvent) => void;
  /**
   * The active editor replaces its SVG inside the same layer transform. A
   * read-only Scene always renders the SVG.
   */
  textEditor?: LiveTextEditorSlot | null;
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
  // The real page length drives open-ended exit windows; compute it once per
  // Scene render instead of once per layer so the layer loop stays O(n).
  const pageDuration = useMemo(
    () => (playback ? pagePlaybackDuration(project, page) : undefined),
    [playback, project, page],
  );
  const stage = useMemo(
    () => ({ width: project.width, height: project.height }),
    [project.width, project.height],
  );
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
      onClick={onStageClick}
      onPointerDown={(event) => {
        if (onBackgroundPointerDown) onBackgroundPointerDown(event);
        else onSelect?.('');
      }}
    >
      {page.layers.map((original) => {
        const track = page.objectTracks.find((item) => item.id === original.trackId);
        const trackVisible = track ? track.visible : true;
        const overridden =
          layerVisibility && Object.hasOwn(layerVisibility, original.id)
            ? layerVisibility[original.id]
            : undefined;
        const visible =
          overridden !== undefined
            ? overridden
            : playback
              ? layerVisibleOnTrack(page, original, elapsed)
              : original.visible && trackVisible;
        if (!visible) return null;
        const multiDraft = drafts?.find((item) => item.id === original.id)?.patch;
        const l =
          multiDraft || draft?.id === original.id
            ? { ...original, ...(multiDraft ?? draft!.patch) }
            : drag?.id === original.id
              ? { ...original, ...drag }
              : original;
        const editingThis = Boolean(editing && textEditor?.layerId === l.id);
        // Frozen transition scenes keep the pose at their supplied elapsed
        // time. The inline editor uses the base pose so it remains typeable.
        const enterExitActive = playback && !editingThis;
        const sampled = sampleLayerEffects(l, playback ? elapsed : l.appearAt, pageDuration, stage);
        // Same composition as the editor geometry: translate -> rotate ->
        // signed scale. The enter/exit delta joins the same transform while the
        // selection frame keeps reading the raw base pose.
        const visual = enterExitActive ? composeLayerEnterExit(l, sampled) : sampled;
        // Keep the inline textarea un-mirrored and legible even when the layer
        // is flipped or fully transparent.
        const transform = layerVisualTransform(
          editingThis ? { ...l, flipX: false, flipY: false } : l,
          visual,
          playback,
        );
        const cropFrame = l.type === 'image' ? sampled.cropFrame : null;
        const baseOpacity =
          playback && enterExitActive ? sampled.effectiveOpacity : sampled.opacity;
        const effectiveOpacity = editingThis ? Math.max(0.35, baseOpacity) : baseOpacity;
        const clipPath = enterExitActive ? layerClipPath(sampled.enterExit.clipInset) : undefined;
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
              clipPath,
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
            ) : editing && textEditor?.layerId === l.id ? (
              textEditor.element
            ) : (
              <LiveTextRenderer
                layer={l}
                textProgress={enterExitActive ? sampled.enterExit.textProgress : null}
              />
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
      {overlay}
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
type DialoguePlayback = { phase: 'closed' | 'beat' | 'choices'; index: number; serial: number };
function startingDialogue(page: Page | undefined, session: InteractionSession): DialoguePlayback {
  if (!page?.dialogue?.enabled || page.dialogue.autoStart === false)
    return { phase: 'closed', index: -1, serial: 0 };
  const index = nextDialogueBeat(page, session);
  return { phase: index >= 0 ? 'beat' : 'choices', index, serial: 0 };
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
  const definitions = snapshot.variables ?? [];
  const [initialEntry] = useState(() =>
    resolveNavigation(
      snapshot.pages,
      definitions,
      createInteractionSession(definitions),
      null,
      startId,
    ),
  );
  const [session, setSession] = useState(initialEntry.session);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [interactionNotice, setInteractionNotice] = useState('');
  const [dialogue, setDialogue] = useState(() =>
    startingDialogue(
      snapshot.pages.find(({ id }) => id === (initialEntry.pageId ?? startId)),
      session,
    ),
  );
  const [fullyVisible, setFullyVisible] = useState(false);
  const revealBeat = useCallback(() => setFullyVisible(true), []);
  const [muted, setMuted] = useState(false);
  const [pageId, setPageId] = useState(initialEntry.pageId ?? startId),
    [entry, setEntry] = useState(0),
    [nextId, setNextId] = useState<string | null>(null),
    [elapsed, setElapsed] = useState(0),
    [finished, setFinished] = useState(false),
    [error, setError] = useState('');
  const busy = useRef(false),
    transitionTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    clock = useRef<number | null>(null),
    enteredKeyRef = useRef(''),
    firedMarkersRef = useRef(new Set<string>()),
    elapsedRef = useRef(0);
  elapsedRef.current = elapsed;
  const audioEngine = useRef<AudioPlaybackEngine | null>(null);
  const page = snapshot.pages.find((p) => p.id === pageId)!;
  const beat = page.dialogue?.beats[dialogue.index];
  const style = dialogueStyleFor(page.dialogue, snapshot.dialogueStyles ?? []);
  const voiceId = dialogue.phase === 'beat' ? beat?.voiceAssetId : null;

  /**
   * One engine lives for the whole reading session so a global BGM/ambience
   * channel can keep its progress across page changes. Page-local clips are
   * stopped by navigation; the persistent channels are not.
   */
  function audio() {
    if (!audioEngine.current) {
      audioEngine.current = new AudioPlaybackEngine({
        resolveAssetUrl,
        onError: (message) => setError(message),
      });
    }
    return audioEngine.current;
  }

  useEffect(() => {
    if (nextId) return;
    setError('');
    const engine = audio();
    engine.setProject(snapshot);
    engine.startPage(snapshot, page, {
      includeGlobal: true,
      inheritedGlobal: entry === 0 && pageId === startId && startId !== snapshot.startPageId,
    });
    // Navigation cleanup only stops this page's local clips; the persistent
    // global channels live on inside the engine until the reader unmounts.
    return () => engine.stopLocal();
    // The engine lives in a ref and keeps its own error closure; page identity
    // and the snapshot are the real restart keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, entry, nextId, snapshot, page, resolveAssetUrl]);
  useEffect(() => {
    if (nextId) return;
    if (clock.current !== null) cancelAnimationFrame(clock.current);
    clock.current = null;
    setElapsed(0);
    elapsedRef.current = 0;
    firedMarkersRef.current.clear();
    // Open-ended layers must keep sampling until the shared real page length
    // (minimum duration, unfinished audio, enter + exit), not only until the
    // last layer clip; authored markers keep their old reach.
    const clockEnd = sceneClockEnd(snapshot, page);
    const checkMarkers = (seconds: number) => {
      for (const marker of page.markers) {
        if (marker.at <= seconds + 0.001 && !firedMarkersRef.current.has(marker.id)) {
          firedMarkersRef.current.add(marker.id);
          dispatchTriggerRef.current({ kind: 'timeline-marker', markerId: marker.id });
        }
      }
    };
    checkMarkers(0);
    if (clockEnd <= 0) return;
    let frame = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const seconds = Math.max(0, (now - started) / 1000);
      elapsedRef.current = seconds;
      setElapsed(seconds);
      checkMarkers(seconds);
      if (seconds < clockEnd + 0.02) {
        frame = requestAnimationFrame(tick);
        clock.current = frame;
      } else clock.current = null;
    };
    frame = requestAnimationFrame(tick);
    clock.current = frame;
    return () => cancelAnimationFrame(frame);
  }, [pageId, entry, nextId, page, snapshot]);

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
      audioEngine.current?.dispose();
      audioEngine.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!voiceId || nextId) return;
    return audio().playDialogueVoice(voiceId);
    // The engine instance is stable for this Player.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceId, pageId, entry, dialogue.serial, nextId]);

  const layerBaseVisible = useCallback((targetPage: Page, layerId: string, at: number): boolean => {
    const item = targetPage.layers.find((layer) => layer.id === layerId);
    return item ? layerVisibleOnTrack(targetPage, item, at) : false;
  }, []);

  function transitionToPage(id: string, nextSession: InteractionSession, restart = false) {
    const target = snapshot.pages.find((p) => p.id === id);
    if (!target || busy.current) return;
    if (restart) audio().stopAll();
    busy.current = true;
    audio().stopLocal();
    const finish = () => {
      transitionTimer.current = null;
      setElapsed(0);
      elapsedRef.current = 0;
      setFinished(false);
      setPageId(id);
      setDialogue(startingDialogue(target, nextSession));
      setFullyVisible(false);
      setEntry((x) => x + 1);
      setNextId(null);
      busy.current = false;
    };
    if (target.transition.type === 'fade') {
      setNextId(id);
      transitionTimer.current = setTimeout(finish, target.transition.duration * 1000);
    } else finish();
  }

  function applyRuntimeEffects(targetPage: Page, effects: RuntimeEffect[]) {
    for (const effect of effects) {
      if (effect.kind === 'play-sfx') audio().playSfx(effect.assetId, effect.volumeDb ?? 0);
      else if (effect.kind === 'set-global-audio')
        audio().setGlobalCue(effect.channel, effect.cueId);
      else if (effect.kind === 'show-notice') setInteractionNotice(effect.message);
      else if (effect.kind === 'jump-beat') {
        const index = targetPage.dialogue?.beats.findIndex(({ id }) => id === effect.beatId) ?? -1;
        if (index >= 0) {
          setDialogue((prev) => ({ phase: 'beat', index, serial: prev.serial + 1 }));
          setFullyVisible(false);
        }
      }
    }
  }

  function dispatchTrigger(trigger: Parameters<typeof runInteractionEvent>[4]) {
    if (busy.current || nextId) return;
    const result = runInteractionEvent(
      snapshot.pages,
      definitions,
      page,
      sessionRef.current,
      trigger,
      (layerId) => layerBaseVisible(page, layerId, elapsedRef.current),
    );
    sessionRef.current = result.session;
    setSession(result.session);
    if (result.notice) setInteractionNotice(result.notice);
    applyRuntimeEffects(page, result.effects);
    if (result.pageId) transitionToPage(result.pageId, result.session);
  }
  const dispatchTriggerRef = useRef(dispatchTrigger);
  dispatchTriggerRef.current = dispatchTrigger;

  useEffect(() => {
    if (nextId) return;
    const visitKey = pageId + ':' + entry;
    if (enteredKeyRef.current === visitKey) return;
    enteredKeyRef.current = visitKey;
    dispatchTriggerRef.current({ kind: 'page-enter' });
  }, [pageId, entry, nextId]);

  function advanceDialogue() {
    if (dialogue.phase !== 'beat' || !beat || busy.current) return;
    if (!fullyVisible) {
      revealBeat();
      return;
    }
    const nextSession = applyMutations(
      sessionRef.current,
      definitions,
      beat.effects,
      JSON.stringify(['beat', page.id, beat.id]),
    );
    sessionRef.current = nextSession;
    setSession(nextSession);
    const nextChoices = visibleChoices(page.exits, nextSession);
    const index =
      beat.afterBeat === 'next' || beat.afterBeat === undefined
        ? nextDialogueBeat(page, nextSession, dialogue.index)
        : -1;
    let phase: DialoguePlayback['phase'];
    if (beat.afterBeat === 'close') phase = 'closed';
    else if (index >= 0) phase = 'beat';
    else if (page.dialogue?.enabled || (beat.afterBeat === 'choices' && nextChoices.length > 0))
      phase = nextChoices.length > 0 ? 'choices' : 'closed';
    else phase = 'closed';
    setDialogue({ phase, index: index < 0 ? dialogue.index : index, serial: dialogue.serial + 1 });
    setFullyVisible(false);
  }
  const advanceDialogueRef = useRef(advanceDialogue);
  advanceDialogueRef.current = advanceDialogue;

  useEffect(() => {
    if (dialogue.phase !== 'beat') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('button, input, select, summary, textarea')
      )
        return;
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        advanceDialogueRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialogue.phase]);

  function navigate(destination: string | Page['exits'][number], restart = false) {
    if (busy.current) return;
    const result = resolveNavigation(
      snapshot.pages,
      definitions,
      restart ? createInteractionSession(definitions) : sessionRef.current,
      restart ? null : pageId,
      destination,
    );
    sessionRef.current = result.session;
    setSession(result.session);
    setInteractionNotice(result.notice ?? '');
    if (!result.pageId) return;
    transitionToPage(result.pageId, result.session, restart);
  }
  const next = snapshot.pages.find((p) => p.id === nextId);
  const choices = visibleChoices(page.exits, session);
  const debugging =
    !reader &&
    (definitions.length > 0 || snapshot.pages.some((item) => item.interactionGraph?.nodes.length));
  const asset = (id: string) => resolveAssetUrl(snapshot, id);
  const choiceButtons = (inDialogue = false) =>
    choices.map(({ exit: e, locked }) => (
      <button
        key={e.id}
        disabled={!!nextId || !e.target || locked}
        style={inDialogue ? dialogueChoiceStyle(style, asset) : undefined}
        title={locked ? e.lockedHint || '条件未满足' : !e.target ? '此出口尚未连接目标页面' : ''}
        onClick={() => navigate(e)}
      >
        {e.label || '继续'}
        {locked ? ' · ' + (e.lockedHint || '条件未满足') : !e.target ? ' · 未连接' : ''}
      </button>
    ));
  const overlayChoices =
    dialogue.phase === 'choices' && choices.length > 0 ? choiceButtons(true) : undefined;
  const showDialogueOverlay =
    dialogue.phase !== 'closed' &&
    !next &&
    Boolean((dialogue.phase === 'beat' && beat) || overlayChoices);
  const showFooterChoices = page.dialogue?.enabled !== true || !showDialogueOverlay;
  const canExplore = hasInteractiveProgress(page, session, (layerId) =>
    layerBaseVisible(page, layerId, elapsed),
  );
  const showRestart = !choices.length && dialogue.phase !== 'beat' && !canExplore;
  const activeHotspots =
    !showDialogueOverlay && !next
      ? (page.hotspots ?? []).filter((hotspot) =>
          hotspotIsActive(hotspot, session, (layerId) => layerBaseVisible(page, layerId, elapsed)),
        )
      : [];
  // Layer-bound hotspots reuse the exact scene composition so the clickable
  // rectangle stays glued to the animated body without changing the routing
  // visibility rules.
  const hotspotStage = { width: snapshot.width, height: snapshot.height };
  const hotspotPageDuration = pagePlaybackDuration(snapshot, page);
  const stageOverlay = (
    <>
      {activeHotspots.length > 0 && (
        <div className="stage-hotspots" aria-label="画面交互热区">
          {activeHotspots.map((hotspot) => {
            const onHit = (event: React.MouseEvent | React.KeyboardEvent) => {
              event.stopPropagation();
              dispatchTrigger({ kind: 'hotspot-click', hotspotId: hotspot.id });
            };
            const onHover = () => dispatchTrigger({ kind: 'hotspot-hover', hotspotId: hotspot.id });
            if (hotspot.kind === 'rect' && hotspot.rect) {
              const r = hotspot.rect;
              return (
                <button
                  key={hotspot.id}
                  type="button"
                  className="stage-hotspot-rect"
                  data-hotspot={hotspot.id}
                  aria-label={hotspot.name}
                  title={hotspot.tooltip || hotspot.name}
                  style={{ left: r.x, top: r.y, width: r.width, height: r.height }}
                  onClick={onHit}
                  onMouseEnter={onHover}
                />
              );
            }
            if (hotspot.kind === 'layer' && hotspot.targetLayerId) {
              const targetLayer = page.layers.find((item) => item.id === hotspot.targetLayerId);
              if (!targetLayer) return null;
              const hotspotTransform = layerVisualTransform(
                targetLayer,
                composeLayerEnterExit(
                  targetLayer,
                  sampleLayerEffects(targetLayer, elapsed, hotspotPageDuration, hotspotStage),
                ),
              );
              return (
                <button
                  key={hotspot.id}
                  type="button"
                  className="stage-hotspot-layer"
                  data-hotspot={hotspot.id}
                  aria-label={hotspot.name}
                  title={hotspot.tooltip || hotspot.name}
                  style={{
                    left: targetLayer.x,
                    top: targetLayer.y,
                    width: targetLayer.width,
                    height: targetLayer.height,
                    transformOrigin:
                      targetLayer.pivot.x * 100 + '% ' + targetLayer.pivot.y * 100 + '%',
                    transform: hotspotTransform,
                  }}
                  onClick={onHit}
                  onMouseEnter={onHover}
                />
              );
            }
            if (hotspot.kind === 'polygon' && hotspot.points?.length) {
              return (
                <svg
                  key={hotspot.id}
                  className="stage-hotspot-svg"
                  width={snapshot.width}
                  height={snapshot.height}
                  viewBox={'0 0 ' + snapshot.width + ' ' + snapshot.height}
                >
                  <polygon
                    className="stage-hotspot-poly"
                    data-hotspot={hotspot.id}
                    role="button"
                    tabIndex={0}
                    aria-label={hotspot.name}
                    points={hotspot.points.map((pt) => pt.x + ',' + pt.y).join(' ')}
                    onClick={onHit}
                    onMouseEnter={onHover}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onHit(event);
                      }
                    }}
                  >
                    <title>{hotspot.tooltip || hotspot.name}</title>
                  </polygon>
                </svg>
              );
            }
            return null;
          })}
        </div>
      )}
      {showDialogueOverlay && (
        <DialogueOverlay
          key={dialogue.serial}
          style={style}
          asset={asset}
          beat={beat}
          revealAll={fullyVisible || dialogue.phase === 'choices'}
          onComplete={revealBeat}
          onAdvance={dialogue.phase === 'beat' ? advanceDialogue : undefined}
          choices={overlayChoices}
        />
      )}
    </>
  );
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
              const next = !muted;
              setMuted(next);
              audio().setMuted(next);
            }}
          >
            {muted ? '取消静音' : '静音'}
          </button>
        )}
        {debugging && (
          <InteractionDebugger
            definitions={definitions}
            session={session}
            onChange={(definition, value) =>
              setSession((current) => {
                const updated = changeVariable(current, definition, value);
                sessionRef.current = updated;
                return updated;
              })
            }
            onReset={() => {
              const fresh = createInteractionSession(definitions);
              sessionRef.current = fresh;
              setSession(fresh);
            }}
          />
        )}
        {headerAction}
      </header>
      {notice && <div className="notice">{notice}</div>}
      {interactionNotice && (
        <div className="notice" role="status">
          {interactionNotice}
        </div>
      )}
      <div className="player-stage">
        <div className="player-scene" key={pageId + ':' + entry}>
          <Scene
            resolveAssetUrl={resolveAssetUrl}
            project={snapshot}
            page={page}
            animate={!next}
            elapsed={elapsed}
            missing={missing}
            layerVisibility={session.layerVisibility}
            onStageClick={
              dialogue.phase === 'beat' && page.dialogue?.clickStageToAdvance !== false
                ? advanceDialogue
                : undefined
            }
            overlay={stageOverlay}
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
              animate={false}
              missing={missing}
            />
          </div>
        )}
      </div>
      <footer>
        <span className="muted">
          {error ||
            (dialogue.phase === 'beat'
              ? '点击或按空格继续对白'
              : canExplore && !choices.length
                ? '点击画面探索'
                : finished
                  ? '本页播放完毕 · 停留在此页'
                  : '选择一个方向，让故事继续')}
        </span>
        <div className="choices">
          {showFooterChoices && choiceButtons()}
          {showRestart && (
            <>
              <span>{page.exits.length ? '当前无可继续选项' : '本次阅读结束'}</span>
              <button
                disabled={!snapshot.startPageId || !!nextId}
                onClick={() => {
                  if (!snapshot.startPageId) return;
                  navigate(snapshot.startPageId, true);
                }}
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
