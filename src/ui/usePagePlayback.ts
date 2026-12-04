import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Page, Project } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/project';
import { roundMilliseconds } from '../core/timeline-model';
import {
  AudioPlaybackEngine,
  GLOBAL_AUDIO_PREVIEW_ALIAS,
  GLOBAL_AUDIO_PREVIEW_EVENT,
  GLOBAL_AUDIO_PREVIEW_TOGGLE_EVENT,
  globalAudioPreviewEnabled,
} from '../player/audio-engine';
import { assetURL } from './api';
import { readGlobalAudioPreviewEnabled } from './global-audio-preview';
import { hasWorkbenchModal } from './shortcut-routing';
import { matchesShortcut } from './shortcuts';
import { clamp, timelineExtent } from './timeline-scale';

export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** Compact signature of the live local mix: mute, solo and the track fader. */
function pageAudioMixSignature(page: Page): string {
  return JSON.stringify({
    tracks: page.audioTracks.map((track) => ({
      id: track.id,
      muted: track.muted === true,
      solo: track.solo === true,
      gainDb: track.gainDb ?? 0,
    })),
    clips: page.audioClips,
  });
}

/** Compact signature of the global cards and this page's override slot. */
function projectGlobalAudioSignature(project: Project): string {
  return JSON.stringify({
    cues: project.audioCues.map((cue) => ({
      id: cue.id,
      channel: cue.channel,
      mode: cue.mode,
      assetId: cue.assetId,
      volumeDb: cue.volumeDb,
      loop: cue.loop,
      fadeIn: cue.fadeIn,
      fadeOut: cue.fadeOut,
      crossfade: cue.crossfade,
    })),
    routes: project.pages.map((page) => [
      page.id,
      page.globalAudio ?? null,
      page.exits.map((exit) => exit.target),
    ]),
  });
}

export type PagePlayback = {
  time: number;
  duration: number;
  playing: boolean;
  rate: PlaybackRate;
  audioNotice: string | null;
  clearAudioNotice: () => void;
  seek: (nextSeconds: number) => void;
  togglePlay: () => void;
  pause: () => void;
  step: (deltaSeconds: number) => void;
  setRate: (rate: PlaybackRate) => void;
};

/**
 * Single page-scoped playback clock shared by PageCanvas, PageTimeline and
 * any detached timeline window (PF-08). Owns rAF clock, audio scheduling,
 * speed toggle (1x / 2x) and Space / Escape transport shortcuts.
 */
export function usePagePlayback({
  project,
  page,
  time,
  onTime,
  extraDocument = null,
  enabled = true,
}: {
  project: Project;
  page: Page;
  time: number;
  onTime: (time: number) => void;
  /** Detached child window document that also receives Space / Escape. */
  extraDocument?: Document | null;
  /** Disable listeners when this hook is only a fallback inside a hosted timeline. */
  enabled?: boolean;
}): PagePlayback {
  const duration = useMemo(() => timelineExtent(project, page), [project, page]);
  const [playing, setPlaying] = useState(false);
  const [rate, setRateState] = useState<PlaybackRate>(1);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const timeRef = useRef(time);
  timeRef.current = time;
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;

  const engineRef = useRef<AudioPlaybackEngine | null>(null);
  const audioMixRef = useRef<{
    pageId: string;
    global: string;
    tracks: string;
  } | null>(null);
  const globalPreviewRef = useRef(readGlobalAudioPreviewEnabled());
  const getAudioEngine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new AudioPlaybackEngine({
        resolveAssetUrl: assetURL,
        onError: (message) => setAudioNotice(message),
      });
      engineRef.current.setGlobalAudioEnabled(globalPreviewRef.current);
    }
    return engineRef.current;
  }, []);

  useEffect(() => {
    setPlaying(false);
    setAudioNotice(null);
    engineRef.current?.stopAll();
  }, [project.id, page.id]);

  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // The timeline's "listen to the global track" switch is a session event so the
  // transport can keep one hook instance while the timeline header re-renders.
  useEffect(() => {
    globalPreviewRef.current = readGlobalAudioPreviewEnabled();
    if (typeof window === 'undefined') return;
    const apply = (enabled: boolean | null) => {
      if (enabled === null) return;
      globalPreviewRef.current = enabled;
      engineRef.current?.setGlobalAudioEnabled(enabled);
    };
    const onPreview = (event: Event) =>
      apply(globalAudioPreviewEnabled((event as CustomEvent).detail));
    const onToggle = () => apply(!globalPreviewRef.current);
    window.addEventListener(GLOBAL_AUDIO_PREVIEW_EVENT, onPreview);
    window.addEventListener(GLOBAL_AUDIO_PREVIEW_ALIAS, onPreview);
    window.addEventListener(GLOBAL_AUDIO_PREVIEW_TOGGLE_EVENT, onToggle);
    return () => {
      window.removeEventListener(GLOBAL_AUDIO_PREVIEW_EVENT, onPreview);
      window.removeEventListener(GLOBAL_AUDIO_PREVIEW_ALIAS, onPreview);
      window.removeEventListener(GLOBAL_AUDIO_PREVIEW_TOGGLE_EVENT, onToggle);
    };
  }, []);

  useEffect(() => {
    if (!enabled || !playing) return;
    const total = durationRef.current;
    const from = timeRef.current >= total ? 0 : timeRef.current;
    if (from === 0 && timeRef.current >= total) onTimeRef.current(0);
    const audio = getAudioEngine();
    audio.setProject(project);
    audio.setGlobalAudioEnabled(globalPreviewRef.current);
    audio.startPage(project, page, {
      from,
      rate,
      inheritedGlobal: true,
      includeGlobal: globalPreviewRef.current,
    });
    audioMixRef.current = {
      pageId: page.id,
      global: projectGlobalAudioSignature(project),
      tracks: pageAudioMixSignature(page),
    };
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const limit = durationRef.current;
      const next = Math.min(limit, from + ((now - started) / 1000) * rate);
      timeRef.current = next;
      onTimeRef.current(next);
      if (next >= limit - 0.0001) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      audio.stopAll();
    };
    // `timeRef` supplies the clock origin at play/rate-change time; ticking must not
    // restart the effect. The engine is a ref so its onError closure stays stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, playing, rate, project.id, page.id]);

  // While the clock runs, keep the engine pointed at the latest snapshots and
  // push mute/solo/fader or global-card edits through without restarting the
  // transport. Local clips restart at the current page time only for mix edits.
  useEffect(() => {
    if (!enabled || !playing) return;
    const audio = engineRef.current;
    if (!audio) return;
    const global = projectGlobalAudioSignature(project);
    const tracks = pageAudioMixSignature(page);
    const previous = audioMixRef.current;
    if (!previous || previous.pageId !== page.id) {
      // A page/project switch is handled by the play-start effect; do not
      // resurrect the previous page's audio from this update pass.
      audioMixRef.current = { pageId: page.id, global, tracks };
      return;
    }
    audio.setProject(project);
    if (previous.tracks !== tracks) {
      audio.startLocal(page, timeRef.current, rate);
    }
    if (previous.tracks !== tracks || previous.global !== global) {
      audio.reapplyGlobal(project, page);
    }
    audioMixRef.current = { pageId: page.id, global, tracks };
    // The clock and engine refs are intentionally read live; only real snapshot
    // or mix changes should re-settle the audio graph.
  }, [enabled, playing, project, page, rate]);

  const pause = useCallback(() => {
    setPlaying(false);
  }, []);

  const seek = useCallback((nextSeconds: number) => {
    setPlaying(false);
    const position = clamp(roundMilliseconds(nextSeconds), 0, PAGE_TIME_LIMIT);
    timeRef.current = position;
    onTimeRef.current(position);
  }, []);

  const step = useCallback((deltaSeconds: number) => {
    setPlaying(false);
    const position = clamp(
      roundMilliseconds(timeRef.current + deltaSeconds),
      0,
      durationRef.current,
    );
    timeRef.current = position;
    onTimeRef.current(position);
  }, []);

  const togglePlay = useCallback(() => {
    setPlaying((wasPlaying) => {
      if (wasPlaying) return false;
      if (timeRef.current >= durationRef.current) {
        timeRef.current = 0;
        onTimeRef.current(0);
      }
      return true;
    });
  }, []);

  const setRate = useCallback((nextRate: PlaybackRate) => {
    setRateState(nextRate);
  }, []);

  const clearAudioNotice = useCallback(() => {
    setAudioNotice(null);
  }, []);

  const toggleRef = useRef(togglePlay);
  toggleRef.current = togglePlay;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  useEffect(() => {
    if (!enabled) return;
    const documents = new Set<Document>();
    if (typeof document !== 'undefined') documents.add(document);
    if (extraDocument) documents.add(extraDocument);
    const onKeyDown = (event: KeyboardEvent) => {
      const doc = event.currentTarget as Document;
      // Dialogs, settings and in-panel confirmations suspend the transport too.
      if (hasWorkbenchModal(doc)) return;
      // Mode-level stop answers Escape only while playing; local panel cancels
      // run first (React handlers) and leave Escape untouched for this layer.
      if (playingRef.current && matchesShortcut('page.stop', event)) {
        event.preventDefault();
        setPlaying(false);
        return;
      }
      if (!matchesShortcut('page.play', event)) return;
      event.preventDefault();
      if (event.repeat) return;
      toggleRef.current();
    };
    documents.forEach((doc) => doc.addEventListener('keydown', onKeyDown));
    return () => documents.forEach((doc) => doc.removeEventListener('keydown', onKeyDown));
  }, [enabled, extraDocument]);

  return {
    time,
    duration,
    playing,
    rate,
    audioNotice,
    clearAudioNotice,
    seek,
    togglePlay,
    pause,
    step,
    setRate,
  };
}
