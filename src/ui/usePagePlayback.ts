import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GlobalAudioChannel, Page, Project } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/timeline-model';
import { roundMilliseconds } from '../core/timeline-model';
import { AudioPlaybackEngine, type AudioMeterSource } from '../player/audio-engine';
import { assetURL } from './api';
import {
  GLOBAL_AUDIO_PREVIEW_CHANNELS,
  readGlobalChannelPreview,
  subscribeGlobalChannelPreview,
} from './global-audio-preview';
import { hasWorkbenchModal } from './shortcut-routing';
import { matchesShortcut } from './shortcuts';
import { clamp, timelineExtent } from './timeline-scale';

export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** Live per-track fader values keyed by track id. */
export type TrackGainMap = Record<string, number>;

/**
 * Structural signature of one page's local mix: clips plus the mute/solo
 * topology. Pure gain moves, locks and names are deliberately excluded so a
 * fader drag can hot-update the running graph instead of restarting it.
 */
export function pageAudioTopologySignature(page: Page): string {
  return JSON.stringify({
    tracks: page.audioTracks.map((track) => ({
      id: track.id,
      muted: track.muted === true,
      solo: track.solo === true,
    })),
    clips: page.audioClips,
    music: page.music,
    voice: page.voice,
  });
}

/** Clip/legacy signature of a page's local audio (excludes pure track M/S, order & gains). */
function pageLocalClipSignature(page: Page): string {
  return JSON.stringify({
    clips: page.audioClips,
    music: page.music,
    voice: page.voice,
  });
}

/** Order-independent mute/solo signature so toggling M/S hot-updates track buses. */
function pageTrackAudibilitySignature(page: Page): string {
  return JSON.stringify(
    [...page.audioTracks]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((track) => [track.id, track.muted === true, track.solo === true]),
  );
}

/** Current fader values, for the gain-only diff between two snapshots. */
export function pageTrackGains(page: Page): TrackGainMap {
  return Object.fromEntries(page.audioTracks.map((track) => [track.id, track.gainDb ?? 0]));
}

/** Track gains that changed between two snapshots, in track order. */
export function changedTrackGains(
  previous: TrackGainMap,
  next: TrackGainMap,
): Array<{ trackId: string; gainDb: number }> {
  const changed: Array<{ trackId: string; gainDb: number }> = [];
  for (const trackId of Object.keys(next)) {
    if (previous[trackId] !== next[trackId]) changed.push({ trackId, gainDb: next[trackId] });
  }
  return changed;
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
  /** Peak linear amplitude of one mixer meter; 0 while idle or HTMLAudio-only. */
  readMeter: (source: AudioMeterSource) => number;
  /**
   * Live fader preview for one local track (no project write) while a mixer or
   * head drag is in flight; `null` restores the stored value.
   */
  setTrackGainPreview: (
    trackId: string,
    gainDb: number | null,
    completed?: { expected: number; keepGain: boolean },
  ) => void;
  /**
   * Live duck-fader preview for one global channel (no project write) while a
   * mixer drag is in flight; `null` restores the stored value.
   */
  setGlobalDuckPreview?: (
    channel: GlobalAudioChannel,
    duckDb: number | null,
    completed?: { expected: number; keepGain: boolean },
  ) => void;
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
  navigationToken = 0,
}: {
  project: Project;
  page: Page;
  time: number;
  onTime: (time: number) => void;
  /** Detached child window document that also receives Space / Escape. */
  extraDocument?: Document | null;
  /** Disable listeners when this hook is only a fallback inside a hosted timeline. */
  enabled?: boolean;
  /** Incremented by PageFlowNav jumps so self-loop navigation (A -> A) still pauses cleanly. */
  navigationToken?: number;
}): PagePlayback {
  const duration = useMemo(() => timelineExtent(project, page), [project, page]);
  const playbackPage = project.id + ':' + page.id + ':' + navigationToken;
  const [playingPage, setPlayingPage] = useState<string | null>(null);
  // Page switches must render paused before the playback effects see the new
  // page, or an old play state can start the destination audio once.
  const playing = playingPage === playbackPage;
  const [rate, setRateState] = useState<PlaybackRate>(1);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const timeRef = useRef(time);
  timeRef.current = time;
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;
  const pageRef = useRef(page);
  pageRef.current = page;

  const engineRef = useRef<AudioPlaybackEngine | null>(null);
  const mixRef = useRef<{
    pageId: string;
    clipSig: string;
    audibilitySig: string;
    gains: TrackGainMap;
  } | null>(null);
  /** Last global-card signature, so a fader move never re-schedules a global voice. */
  const globalSignatureRef = useRef<string | null>(null);
  /** Previews are dropped on commit, cancel, page switch and unmount. */
  const gainPreviewRef = useRef<Map<string, number>>(new Map());
  const globalDuckPreviewRef = useRef<Partial<Record<GlobalAudioChannel, number>>>({});
  const getAudioEngine = useCallback(() => {
    if (!engineRef.current) {
      const engine = new AudioPlaybackEngine({
        resolveAssetUrl: assetURL,
        onError: (message) => setAudioNotice(message),
      });
      const preview = readGlobalChannelPreview();
      for (const channel of GLOBAL_AUDIO_PREVIEW_CHANNELS)
        engine.setGlobalChannelPreviewEnabled(channel, preview[channel]);
      engineRef.current = engine;
    }
    return engineRef.current;
  }, []);

  useEffect(() => {
    setPlayingPage(null);
    setAudioNotice(null);
    gainPreviewRef.current.clear();
    globalDuckPreviewRef.current = {};
    mixRef.current = null;
    globalSignatureRef.current = null;
    engineRef.current?.stopAll();
  }, [project.id, page.id, navigationToken]);

  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // The timeline heads and the mixer strips observe one authoring-only session
  // state, so a channel switch never writes the project or cuts the other channel.
  useEffect(() => {
    if (!enabled) return;
    return subscribeGlobalChannelPreview((state) => {
      const engine = engineRef.current;
      if (!engine) return;
      for (const channel of GLOBAL_AUDIO_PREVIEW_CHANNELS)
        engine.setGlobalChannelPreviewEnabled(channel, state[channel]);
    });
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !playing) return;
    const total = durationRef.current;
    const from = timeRef.current >= total ? 0 : timeRef.current;
    if (from === 0 && timeRef.current >= total) onTimeRef.current(0);
    const audio = getAudioEngine();
    const preview = readGlobalChannelPreview();
    for (const channel of GLOBAL_AUDIO_PREVIEW_CHANNELS)
      audio.setGlobalChannelPreviewEnabled(channel, preview[channel]);
    audio.setProject(project);
    audio.startPage(project, page, {
      from,
      rate,
      inheritedGlobal: true,
    });
    for (const [trackId, db] of gainPreviewRef.current) audio.setLocalTrackGain(trackId, db);
    for (const channel of GLOBAL_AUDIO_PREVIEW_CHANNELS) {
      const duckDb = globalDuckPreviewRef.current[channel];
      if (duckDb !== undefined) audio.setGlobalChannelDuckPreview(channel, duckDb);
    }
    mixRef.current = {
      pageId: page.id,
      clipSig: pageLocalClipSignature(page),
      audibilitySig: pageTrackAudibilitySignature(page),
      gains: pageTrackGains(page),
    };
    // startPage already applied these cards; remember them so the first mix pass
    // never schedules the global voices a second time.
    globalSignatureRef.current = projectGlobalAudioSignature(project);
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const limit = durationRef.current;
      const next = Math.min(limit, from + ((now - started) / 1000) * rate);
      timeRef.current = next;
      onTimeRef.current(next);
      if (next >= limit - 0.0001) {
        setPlayingPage(null);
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

  // While the clock runs, keep the engine pointed at the latest snapshots. Only
  // clip/legacy edits restart local voices; M/S toggles and fader moves hot-update
  // the persistent track buses without a restart or a seek.
  useEffect(() => {
    if (!enabled || !playing) return;
    const audio = engineRef.current;
    if (!audio) return;
    const global = projectGlobalAudioSignature(project);
    const clipSig = pageLocalClipSignature(page);
    const audibilitySig = pageTrackAudibilitySignature(page);
    const gains = pageTrackGains(page);
    const previous = mixRef.current;
    if (!previous || previous.pageId !== page.id) {
      // A page/project switch is handled by the play-start effect; do not
      // resurrect the previous page's audio from this update pass.
      mixRef.current = { pageId: page.id, clipSig, audibilitySig, gains };
      return;
    }
    audio.setProject(project);
    if (previous.clipSig !== clipSig) {
      audio.startLocal(page, timeRef.current, rate);
      for (const [trackId, db] of gainPreviewRef.current) audio.setLocalTrackGain(trackId, db);
    } else {
      if (previous.audibilitySig !== audibilitySig) {
        audio.syncLocalTrackAudibility(page, timeRef.current);
      }
      for (const change of changedTrackGains(previous.gains, gains))
        if (!gainPreviewRef.current.has(change.trackId))
          audio.setLocalTrackGain(change.trackId, change.gainDb);
    }
    // Global cards and the page override slot ride their own signature so local
    // fader/mute/solo/clip edits never re-schedule a global voice.
    if (globalSignatureRef.current !== global) {
      audio.reapplyGlobal(project, page);
    }
    globalSignatureRef.current = global;
    mixRef.current = { pageId: page.id, clipSig, audibilitySig, gains };
    // The clock and engine refs are intentionally read live; only real snapshot
    // or mix changes should re-settle the audio graph.
  }, [enabled, playing, project, page, rate]);

  const setGlobalDuckPreview = useCallback<NonNullable<PagePlayback['setGlobalDuckPreview']>>(
    (channel, duckDb, completed) => {
      if (duckDb === null) {
        const active = globalDuckPreviewRef.current[channel];
        if (active === undefined || (completed && active !== completed.expected)) return;
        delete globalDuckPreviewRef.current[channel];
        engineRef.current?.setGlobalChannelDuckPreview(channel, null, {
          keepGain: completed?.keepGain,
        });
        return;
      }
      globalDuckPreviewRef.current[channel] = duckDb;
      engineRef.current?.setGlobalChannelDuckPreview(channel, duckDb);
    },
    [],
  );

  const setTrackGainPreview = useCallback<PagePlayback['setTrackGainPreview']>(
    (trackId, gainDb, completed) => {
      if (gainDb === null) {
        const active = gainPreviewRef.current.get(trackId);
        if (active === undefined || (completed && active !== completed.expected)) return;
        gainPreviewRef.current.delete(trackId);
        if (completed?.keepGain) return;
        const track = pageRef.current.audioTracks.find((item) => item.id === trackId);
        engineRef.current?.setLocalTrackGain(trackId, track?.gainDb ?? 0);
        return;
      }
      gainPreviewRef.current.set(trackId, gainDb);
      engineRef.current?.setLocalTrackGain(trackId, gainDb);
    },
    [],
  );

  const readMeter = useCallback(
    (source: AudioMeterSource) => engineRef.current?.readMeter(source) ?? 0,
    [],
  );

  const pause = useCallback(() => {
    setPlayingPage(null);
  }, []);

  const seek = useCallback((nextSeconds: number) => {
    setPlayingPage(null);
    const position = clamp(roundMilliseconds(nextSeconds), 0, PAGE_TIME_LIMIT);
    timeRef.current = position;
    onTimeRef.current(position);
  }, []);

  const step = useCallback((deltaSeconds: number) => {
    setPlayingPage(null);
    const position = clamp(
      roundMilliseconds(timeRef.current + deltaSeconds),
      0,
      durationRef.current,
    );
    timeRef.current = position;
    onTimeRef.current(position);
  }, []);

  const togglePlay = useCallback(() => {
    setPlayingPage((activePage) => {
      if (activePage === playbackPage) return null;
      if (timeRef.current >= durationRef.current) {
        timeRef.current = 0;
        onTimeRef.current(0);
      }
      return playbackPage;
    });
  }, [playbackPage]);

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
        setPlayingPage(null);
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
    readMeter,
    setTrackGainPreview,
    setGlobalDuckPreview,
  };
}
