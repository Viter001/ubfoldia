import {
  clampAudioDb,
  dbToGain,
  resolvePageGlobalAudio,
  sampleAudioClip,
} from '../core/audio-effects';
import type {
  AudioClip,
  AudioCue,
  AudioFilter,
  GlobalAudioChannel,
  Page,
  PageGlobalAudioSlot,
  Project,
} from '../core/project';

/** Resolves a project asset id to a URL the browser can load. */
export type ResolveAudioAsset = (project: Project, assetId: string) => string;

/** Session event used by the timeline's "listen to the global track" switch. */
export const GLOBAL_AUDIO_PREVIEW_EVENT = 'studio:global-audio-preview';
/** Convenience alias accepted from older UI code. */
export const GLOBAL_AUDIO_PREVIEW_TOGGLE_EVENT = 'studio:toggle-global-audio-preview';
/** Second alias so both the editorial and the flow surfaces can talk to us. */
export const GLOBAL_AUDIO_PREVIEW_ALIAS = 'studio:audio-preview-global';

export type AudioEngineMode = 'auto' | 'element' | 'webaudio';

export type AudioPlaybackOptions = {
  resolveAssetUrl: ResolveAudioAsset;
  /** Force one transport (tests / diagnostics). "auto" prefers Web Audio. */
  mode?: AudioEngineMode;
  /** Injected for deterministic tests; defaults to a real <audio> element. */
  createAudio?: (url: string) => HTMLAudioElement;
  /** Injected AudioContext factory; defaults to the shared lazy context. */
  createContext?: () => AudioContext | null;
  /** Seconds clock; defaults to performance.now() / 1000. */
  now?: () => number;
  /** Report a recoverable playback problem (missing/blocked media). */
  onError?: (message: string) => void;
  /** Disable the internal rAF/setTimeout pump (tests drive pump()). */
  autoTick?: boolean;
};

export type GlobalChannelSnapshot = {
  cueId: string | null;
  assetId: string | null;
  playing: boolean;
  gain: number;
  gainDb: number | null;
};

/**
 * Address of one mixer meter: a local track bus, one persistent global channel
 * bus, or the main output after the limiter. A HTMLAudio-only session has no
 * analysers, so every reading is 0 (the UI shows an idle meter).
 */
export type AudioMeterSource =
  | { kind: 'track'; trackId: string }
  | { kind: 'global'; channel: GlobalAudioChannel }
  | { kind: 'master' };

/** Time constant for a live fader move; fast enough to feel immediate. */
const FADER_SMOOTH_SECONDS = 0.03;
/** Time constant for the editor-only per-channel preview mute. */
const CHANNEL_SMOOTH_SECONDS = 0.02;
/** Analyser window used by the mixer meters (about 46 ms at 44.1 kHz). */
const METER_FFT_SIZE = 2048;
const PEAK_CURVE_RANGE = 4;
const PEAK_KNEE = 0.9;
const PEAK_CURVE_POINTS = 1025;
const masterPeakCurve = Float32Array.from({ length: PEAK_CURVE_POINTS }, (_, index) => {
  // A WaveShaper's input spans [-1, 1]. The paired gain maps overshoots in
  // [-4, 4] into that domain while the curve preserves the original low levels.
  const sample = ((2 * index) / (PEAK_CURVE_POINTS - 1) - 1) * PEAK_CURVE_RANGE;
  const magnitude = Math.abs(sample);
  if (magnitude <= PEAK_KNEE) return sample;
  const margin = 1 - PEAK_KNEE;
  return Math.sign(sample) * (1 - margin * Math.exp((PEAK_KNEE - magnitude) / margin));
});

type Ramp = { from: number; to: number; start: number; duration: number };

type WebNodes = {
  source: MediaElementAudioSourceNode;
  output: AudioNode;
  extraNodes: AudioNode[];
  panner: StereoPannerNode | null;
  clipGain: GainNode;
};

/**
 * One persistent bus: the audio gain plus channel meter taps. The taps split
 * left/right so an anti-phase stereo source cannot cancel itself in the meter;
 * their outputs end in a shared silent sink that keeps them processed. When a
 * splitter is unavailable the bus falls back to one in-path analyser.
 */
type MeterBus = {
  gain: GainNode;
  taps: Array<{ analyser: AnalyserNode; buffer: Float32Array<ArrayBuffer> }>;
  /** Extra nodes owned by the bus (the channel splitter / fallback analyser). */
  extra: AudioNode[];
};

type Voice = {
  kind: 'clip' | 'global';
  element: HTMLAudioElement;
  nodes: WebNodes | null;
  gain: number;
  ramp: Ramp | null;
  /** Page-local seconds represented by originNow. */
  originPageTime: number;
  originNow: number;
  rate: number;
  clip: AudioClip | null;
  trackGainDb: number;
  /** Global channel owning this voice; null for local clips and one-shots. */
  channel: GlobalAudioChannel | null;
  /** Page-local second at which the voice must stop, if finite. */
  endPageTime: number | null;
  /** Wall-clock second at which a global fade-out finishes. */
  stopAt: number | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
};

type ChannelState = {
  voice: Voice | null;
  cueId: string | null;
  assetId: string | null;
  baseDb: number;
};

type LocalSession = {
  pageId: string;
  from: number;
  rate: number;
  startedAt: number;
  timers: Set<ReturnType<typeof setTimeout>>;
};

const CHANNELS: GlobalAudioChannel[] = ['bgm', 'ambience'];

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function defaultNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function')
    return performance.now() / 1000;
  return Date.now() / 1000;
}

function defaultCreateAudio(_url: string): HTMLAudioElement {
  return new Audio();
}

function mixToCutoff(mix: number): number {
  // 0 keeps the source nearly untouched; 1 leaves a warm, intelligible low pass.
  return 16000 - clamp(mix, 0, 1) * 15200;
}

/**
 * Whether the Web Audio graph is allowed for one media URL. Exported for tests
 * and for the export precheck documentation.
 *
 * A page opened from file:// can only stream relative export assets through an
 * HTMLAudio element: the media is an opaque origin, so createMediaElementSource
 * would silence it. The Electron editor serves assets from the CORS-enabled
 * book-asset scheme and keeps the full graph.
 */
export function shouldUseWebAudio(
  protocol: string | undefined,
  url: string,
  hasAudioContext: boolean,
): boolean {
  if (!hasAudioContext) return false;
  if (protocol !== 'file:') return true;
  return /^(book-asset|https?|blob|data):/i.test(url);
}

/** Returns the audible track ids, honouring mute and the solo rule. */
export function audibleAudioTrackIds(page: Page): Set<string> {
  const tracks = page.audioTracks;
  const hasSolo = tracks.some((track) => track.solo);
  const allowed = tracks.filter((track) => !track.muted && (!hasSolo || track.solo));
  return new Set(allowed.map((track) => track.id));
}

/** Builds the same local clip list the timeline preview has always played. */
export function pageLocalAudioClips(project: Project, page: Page): AudioClip[] {
  const clips = [...page.audioClips];
  if (page.music)
    clips.push({
      id: 'legacy-music',
      trackId: '',
      assetId: page.music.assetId,
      startAt: page.music.startAt,
      duration: project.assets.find((asset) => asset.id === page.music?.assetId)?.duration ?? 5,
      offset: 0,
      volume: page.music.volume,
      loop: true,
      enabled: true,
      groupId: null,
    });
  if (page.voice)
    clips.push({
      id: 'legacy-voice',
      trackId: '',
      assetId: page.voice.assetId,
      startAt: page.voice.startAt,
      duration: project.assets.find((asset) => asset.id === page.voice?.assetId)?.duration ?? 5,
      offset: 0,
      volume: page.voice.volume,
      loop: false,
      enabled: true,
      groupId: null,
    });
  return clips;
}

let sharedContext: AudioContext | null = null;

function sharedAudioContext(): AudioContext | null {
  if (sharedContext) return sharedContext;
  const globalAudio = globalThis as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const ctor = globalAudio.AudioContext ?? globalAudio.webkitAudioContext;
  if (!ctor) return null;
  try {
    sharedContext = new ctor();
  } catch {
    sharedContext = null;
  }
  return sharedContext;
}

/**
 * Shared transport for the editor timeline, the preview player and the exported
 * reader. It keeps one persistent voice per global channel across page changes,
 * schedules page-local clip effects with sampleAudioClip and falls back to a
 * plain HTMLAudio envelope when the Web Audio graph cannot own the media (most
 * importantly when an exported folder is opened directly through file://).
 */
export class AudioPlaybackEngine {
  private readonly options: AudioPlaybackOptions;
  private project: Project | null = null;
  private page: Page | null = null;
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private peakScale: GainNode | null = null;
  private peakShaper: WaveShaperNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private masterMeterBuffer: Float32Array<ArrayBuffer> | null = null;
  private masterTaps: MeterBus['taps'] = [];
  private masterTapNodes: AudioNode[] = [];
  /** Silent gain that keeps meter taps connected to the destination graph. */
  private meterSink: GainNode | null = null;
  private webAudioBlocked = false;
  private muted = false;
  private disposed = false;
  private globalAudioEnabled = true;
  private local: LocalSession | null = null;
  private clips = new Set<Voice>();
  private globals = new Set<Voice>();
  /** Persistent buses keyed by local track id (never by display name). */
  private trackBuses = new Map<string, MeterBus>();
  /** Persistent buses for the two fixed global channels, keyed separately. */
  private channelBuses = new Map<GlobalAudioChannel, MeterBus>();
  /** Latest fader values of the local session, read again by pending clips. */
  private trackGains = new Map<string, number>();
  /** Audible local track ids (respecting M/S) for the active local session. */
  private trackAudible = new Set<string>();
  /** Local track ids whose clips have already been scheduled in the active session. */
  private scheduledTracks = new Set<string>();
  /** Temporary duck dB preview while dragging a global mixer fader. */
  private globalDuckPreview: Partial<Record<GlobalAudioChannel, number>> = {};
  private channelPreview: Record<GlobalAudioChannel, boolean> = { bgm: true, ambience: true };
  private dialogueStop: (() => void) | null = null;
  private channels: Record<GlobalAudioChannel, ChannelState> = {
    bgm: { voice: null, cueId: null, assetId: null, baseDb: 0 },
    ambience: { voice: null, cueId: null, assetId: null, baseDb: 0 },
  };
  private tickScheduled = false;
  private frame: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: AudioPlaybackOptions) {
    this.options = options;
  }

  setProject(project: Project): void {
    this.project = project;
  }

  /** True when the last graph construction had to fall back to HTMLAudio. */
  get usingElementFallback(): boolean {
    return this.webAudioBlocked || this.options.mode === 'element';
  }

  /** Page-local voices currently alive (used by the transport pause path). */
  get localVoiceCount(): number {
    return this.clips.size;
  }

  /** Snapshot of one persistent global channel for diagnostics and tests. */
  channel(channel: GlobalAudioChannel): GlobalChannelSnapshot {
    const state = this.channels[channel];
    const voice = state.voice;
    const gain = voice ? this.currentGain(voice, this.now()) : 0;
    return {
      cueId: state.cueId,
      assetId: state.assetId,
      playing: Boolean(voice),
      gain,
      gainDb: gain > 0.001 ? Math.max(-60, 20 * Math.log10(gain)) : null,
    };
  }

  /**
   * Plays one page: page-local clips start at from; persistent global channels
   * settle against this page's bindings. The engine never restarts a channel
   * that is already playing the same asset.
   */
  startPage(
    project: Project,
    page: Page,
    options: {
      from?: number;
      rate?: number;
      inheritedGlobal?: boolean;
      includeGlobal?: boolean;
    } = {},
  ): void {
    if (this.disposed) return;
    this.project = project;
    this.page = page;
    const from = Math.max(0, finite(options.from ?? 0));
    const rate = Number.isFinite(options.rate) && (options.rate ?? 0) > 0 ? options.rate! : 1;
    this.startLocal(page, from, rate);
    if (options.includeGlobal === false || !this.globalAudioEnabled) return;
    this.applyGlobalPage(page, options.inheritedGlobal === true);
  }

  /** Starts only the page-local clips (the historical timeline preview API). */
  startLocal(page: Page, from = 0, rate = 1): void {
    if (this.disposed) return;
    this.stopLocal();
    const project = this.project;
    if (!project) return;
    const session: LocalSession = {
      pageId: page.id,
      from,
      rate,
      startedAt: this.now(),
      timers: new Set(),
    };
    this.local = session;
    const audible = audibleAudioTrackIds(page);
    this.trackAudible = new Set(audible);
    this.scheduledTracks = new Set(audible);
    // The fader table is mutable for the whole session: setLocalTrackGain edits
    // it and both running and still-scheduled clips read it when they sound.
    this.trackGains = new Map(
      page.audioTracks.map((track) => [track.id, clampAudioDb(track.gainDb ?? 0)]),
    );
    for (const clip of pageLocalAudioClips(project, page)) {
      if (clip.enabled === false) continue;
      if (clip.trackId && !audible.has(clip.trackId)) continue;
      this.scheduleLocalClip(session, project, clip, from);
    }
    this.scheduleTick();
  }

  private scheduleLocalClip(
    session: LocalSession,
    project: Project,
    clip: AudioClip,
    from: number,
  ): void {
    const asset = project.assets.find((item) => item.id === clip.assetId);
    if (!asset) return;
    const start = Math.max(from, clip.startAt);
    const end = clip.untilPageExit ? Infinity : clip.startAt + clip.duration;
    if (start >= end) return;
    const offset = clip.offset + (start - clip.startAt);
    if (!clip.loop && asset.duration && offset >= asset.duration) return;
    const fire = () => {
      if (this.disposed || this.local !== session) return;
      this.startClipVoice(
        session,
        clip,
        start,
        end,
        offset,
        this.trackGains.get(clip.trackId) ?? 0,
      );
    };
    if (start <= from + 0.0001) fire();
    else {
      const timer = setTimeout(fire, Math.max(0, ((start - from) * 1000) / session.rate));
      session.timers.add(timer);
    }
  }

  /**
   * Hot-updates local track mute/solo audibility on the running session without
   * tearing down unaffected tracks. Tracks muted during playback smoothly ramp
   * their persistent bus to 0; tracks that started muted before play are
   * scheduled on demand when unmuted.
   */
  syncLocalTrackAudibility(page: Page, pageTime: number): void {
    if (this.disposed || !this.local || this.local.pageId !== page.id || !this.project) return;
    const nextAudible = audibleAudioTrackIds(page);
    const previousAudible = this.trackAudible;
    this.trackAudible = new Set(nextAudible);
    for (const track of page.audioTracks) {
      if (!this.trackGains.has(track.id))
        this.trackGains.set(track.id, clampAudioDb(track.gainDb ?? 0));
      const audible = nextAudible.has(track.id);
      const bus = this.trackBuses.get(track.id);
      if (bus && this.context) {
        const gain = audible ? dbToGain(this.trackGains.get(track.id) ?? 0) : 0;
        bus.gain.gain.setTargetAtTime(gain, this.context.currentTime, CHANNEL_SMOOTH_SECONDS);
      }
      if (audible && !previousAudible.has(track.id) && !this.scheduledTracks.has(track.id)) {
        this.scheduledTracks.add(track.id);
        for (const clip of page.audioClips) {
          if (clip.enabled === false || clip.trackId !== track.id) continue;
          this.scheduleLocalClip(this.local, this.project, clip, pageTime);
        }
      }
    }
    for (const voice of this.clips) {
      if (voice.channel === null && voice.clip?.trackId) this.applyElementMute(voice);
    }
    this.scheduleTick();
  }

  /** Dialogue voice and interaction sound effects share mute, fallback and page cleanup. */
  playOneShot(assetId: string, volumeDb = 0): () => void {
    const project = this.project;
    const asset = project?.assets.find((item) => item.id === assetId && item.kind === 'audio');
    if (this.disposed || !project || !asset) return () => {};
    const url = this.options.resolveAssetUrl(project, assetId);
    if (!url) return () => {};
    const element = this.createElement(url, false, 1);
    const voice: Voice = {
      kind: 'clip',
      element,
      nodes: null,
      gain: dbToGain(volumeDb),
      ramp: null,
      originPageTime: 0,
      originNow: this.now(),
      rate: 1,
      clip: null,
      trackGainDb: 0,
      channel: null,
      endPageTime: null,
      stopAt: null,
      stopTimer: null,
    };
    this.clips.add(voice);
    this.connectVoice(voice, url);
    this.applyElementMute(voice);
    this.setVoiceGain(voice, voice.gain);
    const stop = () => {
      element.onended = null;
      element.onerror = null;
      if (this.clips.has(voice)) this.stopVoice(voice);
    };
    element.onended = stop;
    element.onerror = stop;
    void element.play().catch(() => {
      if (this.clips.has(voice)) this.options.onError?.('无法播放素材：' + asset.name);
      stop();
    });
    return stop;
  }

  playSfx(assetId: string, volumeDb = 0): () => void {
    return this.playOneShot(assetId, volumeDb);
  }

  playDialogueVoice(assetId: string): () => void {
    this.stopDialogueVoice();
    const stop = this.playOneShot(assetId, 0);
    this.dialogueStop = stop;
    return () => {
      if (this.dialogueStop === stop) this.dialogueStop = null;
      stop();
    };
  }

  stopDialogueVoice(): void {
    const stop = this.dialogueStop;
    this.dialogueStop = null;
    stop?.();
  }

  setGlobalCue(channel: GlobalAudioChannel, cueId: string | null): void {
    if (this.disposed || !this.globalAudioEnabled) return;
    if (cueId === null) {
      this.settleChannel(channel, { override: 'ignore' }, null);
      return;
    }
    const cue = this.project?.audioCues.find(
      (item) => item.id === cueId && item.channel === channel,
    );
    if (cue) this.settleChannel(channel, {}, cue);
  }

  /** Stops only the page-local voices; global channels keep their progress. */
  stopLocal(): void {
    if (this.local) {
      for (const timer of this.local.timers) clearTimeout(timer);
      this.local.timers.clear();
    }
    this.local = null;
    for (const voice of [...this.clips]) this.stopVoice(voice);
    this.clips.clear();
    this.releaseBuses(this.trackBuses);
    this.trackGains.clear();
    this.trackAudible.clear();
    this.scheduledTracks.clear();
    this.stopTickIfIdle();
  }

  /** Stops everything (transport pause / reader close). */
  stopAll(): void {
    this.stopLocal();
    for (const voice of [...this.globals]) this.stopVoice(voice);
    this.globals.clear();
    for (const channel of CHANNELS) {
      this.channels[channel] = { voice: null, cueId: null, assetId: null, baseDb: 0 };
    }
    this.releaseBuses(this.channelBuses);
    this.globalDuckPreview = {};
    // A stopped transport must not resume the global track merely because the
    // timeline toggles its authoring preview switch back on.
    this.page = null;
    this.stopTickIfIdle();
  }

  /**
   * Re-settles the persistent global channels for the current page. The editor
   * passes its latest immutable project/page snapshots during playback so the
   * live channels never read the state captured when play began.
   */
  reapplyGlobal(project?: Project, page?: Page): void {
    if (project) this.project = project;
    if (page) this.page = page;
    if (!this.page || !this.project || this.disposed || !this.globalAudioEnabled) return;
    this.applyGlobalPage(this.page, true);
  }

  /**
   * Mute switch for the reader header. Muting keeps channel state/progress so
   * unmuting resumes the same track instead of restarting it.
   */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.context)
      this.master.gain.setTargetAtTime(muted ? 0 : 1, this.context.currentTime, 0.01);
    for (const voice of [...this.clips, ...this.globals]) this.applyElementMute(voice);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Editor "listen to the global track while previewing" switch. */
  setGlobalAudioEnabled(enabled: boolean): void {
    if (this.globalAudioEnabled === enabled) return;
    this.globalAudioEnabled = enabled;
    if (!enabled) {
      for (const channel of CHANNELS) {
        this.fadeOutChannel(channel, 0.2);
        this.channels[channel] = { voice: null, cueId: null, assetId: null, baseDb: 0 };
      }
    } else {
      this.reapplyGlobal();
    }
  }

  get isGlobalAudioEnabled(): boolean {
    return this.globalAudioEnabled;
  }

  /**
   * Live fader move for one local track. The shared bus of that track (Web
   * Audio) or every element volume (HTMLAudio fallback) is updated in place, so
   * already-running voices and still-scheduled clips both observe the newest
   * value without a restart, seek or pause. Safe before startLocal; startLocal
   * seeds the table from the page, so callers push a move again after a restart.
   */
  setLocalTrackGain(trackId: string, gainDb: number): void {
    if (this.disposed) return;
    const db = clampAudioDb(gainDb);
    this.trackGains.set(trackId, db);
    const now = this.now();
    for (const voice of this.clips) {
      if (voice.channel !== null || voice.clip?.trackId !== trackId) continue;
      voice.trackGainDb = db;
      if (voice.nodes) continue;
      const pageTime = voice.originPageTime + (now - voice.originNow) * voice.rate;
      this.applyClipSample(voice, pageTime);
    }
    const bus = this.trackBuses.get(trackId);
    if (bus && this.context) {
      const audible = !this.local || this.trackAudible.has(trackId);
      bus.gain.gain.setTargetAtTime(
        audible ? dbToGain(db) : 0,
        this.context.currentTime,
        FADER_SMOOTH_SECONDS,
      );
    }
  }

  /**
   * Live duck-fader preview for one global channel while dragging in the mixer.
   * Updates the running voice gain smoothly without restarting playback.
   */
  setGlobalChannelDuckPreview(
    channel: GlobalAudioChannel,
    duckDb: number | null,
    options?: { keepGain?: boolean },
  ): void {
    if (this.disposed) return;
    const state = this.channels[channel];
    if (duckDb === null) {
      delete this.globalDuckPreview[channel];
      if (options?.keepGain || !state.voice) return;
      const slot = this.page?.globalAudio?.[channel] ?? {};
      const targetDb = state.baseDb + (slot.override === 'duck' ? (slot.duckDb ?? -8) : 0);
      state.voice.ramp = null;
      this.setVoiceGain(state.voice, dbToGain(targetDb));
      return;
    }
    const clamped = clamp(finite(duckDb), -40, 0);
    this.globalDuckPreview[channel] = clamped;
    if (!state.voice) return;
    state.voice.ramp = null;
    this.setVoiceGain(state.voice, dbToGain(state.baseDb + clamped));
  }

  /**
   * Editor-only listen switch for one global channel. The channel bus ramps to
   * silence while the voice keeps running, so unmuting resumes the same song at
   * the same position. The HTMLAudio fallback mutes that channel's element and
   * keeps applying the cue envelope; the master mute still wins.
   */
  setGlobalChannelPreviewEnabled(channel: GlobalAudioChannel, enabled: boolean): void {
    if (this.disposed) return;
    if (this.channelPreview[channel] === enabled) return;
    this.channelPreview[channel] = enabled;
    const bus = this.channelBuses.get(channel);
    if (bus && this.context)
      bus.gain.gain.setTargetAtTime(
        enabled ? 1 : 0,
        this.context.currentTime,
        CHANNEL_SMOOTH_SECONDS,
      );
    for (const voice of this.globals) if (voice.channel === channel) this.applyElementMute(voice);
  }

  /**
   * Peak linear amplitude (0..1) of one mixer meter. Readings come from the
   * analysers already sitting in the graph (track bus, channel bus, master
   * output), using their reused time-domain buffer, so no context or node is
   * created for an idle source. HTMLAudio sessions and unknown buses read 0.
   */
  readMeter(source: AudioMeterSource): number {
    if (this.disposed) return 0;
    if (source.kind === 'master')
      return this.masterTaps.length
        ? this.readTaps(this.masterTaps)
        : this.peakOf(this.masterAnalyser, this.masterMeterBuffer);
    const bus =
      source.kind === 'global'
        ? (this.channelBuses.get(source.channel) ?? null)
        : (this.trackBuses.get(source.trackId) ?? null);
    return bus ? this.readTaps(bus.taps) : 0;
  }

  private readTaps(taps: MeterBus['taps']): number {
    // Each tap is a full-band channel waveform; the reference peak is their
    // maximum, never a sum, so an anti-phase pair still reads its real level.
    let peak = 0;
    for (const tap of taps) {
      const value = this.peakOf(tap.analyser, tap.buffer);
      if (value > peak) peak = value;
    }
    return peak;
  }

  /** Peak absolute sample of one analyser window; 0 when unavailable. */
  private peakOf(analyser: AnalyserNode | null, buffer: Float32Array<ArrayBuffer> | null): number {
    if (!analyser || !buffer) return 0;
    try {
      analyser.getFloatTimeDomainData(buffer);
    } catch {
      return 0;
    }
    let peak = 0;
    for (let index = 0; index < buffer.length; index += 1) {
      const value = Math.abs(buffer[index]);
      if (value > peak) peak = value;
    }
    return peak;
  }

  /** Applies ramps and clip keyframes. The rAF loop calls this automatically. */
  pump(): void {
    if (this.disposed) return;
    const now = this.now();
    for (const voice of [...this.globals]) {
      if (voice.stopAt !== null && now >= voice.stopAt) {
        this.stopVoice(voice);
        this.globals.delete(voice);
        continue;
      }
      this.applyRamp(voice, now);
    }
    for (const voice of [...this.clips]) {
      if (voice.clip) {
        const pageTime = voice.originPageTime + (now - voice.originNow) * voice.rate;
        const sampled = this.sampleLocalVoice(voice, pageTime);
        if (sampled) {
          this.setVoiceGain(voice, sampled.gain);
          this.setVoicePan(voice, sampled.pan);
        }
        if (voice.endPageTime !== null && pageTime >= voice.endPageTime) this.stopVoice(voice);
      }
    }
    this.stopTickIfIdle();
  }

  /** Tears the engine down; the shared AudioContext intentionally survives. */
  dispose(): void {
    if (this.disposed) return;
    this.stopAll();
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.frame !== null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(this.frame);
    this.timer = null;
    this.frame = null;
    this.master?.disconnect();
    this.limiter?.disconnect();
    this.peakScale?.disconnect();
    this.peakShaper?.disconnect();
    this.masterAnalyser?.disconnect();
    for (const node of this.masterTapNodes) node.disconnect();
    this.meterSink?.disconnect();
    this.meterSink = null;
    this.master = null;
    this.limiter = null;
    this.peakScale = null;
    this.peakShaper = null;
    this.masterAnalyser = null;
    this.masterMeterBuffer = null;
    this.masterTaps = [];
    this.masterTapNodes = [];
  }

  private now(): number {
    return this.options.now?.() ?? defaultNow();
  }

  private ensureMaster(): { context: AudioContext; master: GainNode } | null {
    if (this.context && this.master) {
      // Browsers may suspend the shared context after a call/background tab.
      // Cached graph nodes stay valid, but the context must be resumed again.
      if (this.context.state === 'suspended') void this.context.resume().catch(() => {});
      return { context: this.context, master: this.master };
    }
    if (this.webAudioBlocked) return null;
    const context = this.options.createContext
      ? this.options.createContext()
      : sharedAudioContext();
    if (!context) return null;
    let master: GainNode | null = null;
    let limiter: DynamicsCompressorNode | null = null;
    let peakScale: GainNode | null = null;
    let peakShaper: WaveShaperNode | null = null;
    let analyser: AnalyserNode | null = null;
    const masterTapNodes: AudioNode[] = [];
    try {
      if (context.state === 'suspended') void context.resume().catch(() => {});
      master = context.createGain();
      master.gain.value = this.muted ? 0 : 1;
      // Keep a gentle safety limiter on the main bus: +15 dB faders can stack
      // well past 0 dBFS, and the reader should never clip harshly.
      let tail: AudioNode = master;
      if (typeof context.createDynamicsCompressor === 'function') {
        limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -1;
        limiter.knee.value = 3;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.1;
        master.connect(limiter);
        tail = limiter;
      }
      if (typeof context.createWaveShaper === 'function') {
        // The compressor attenuates overload, but its finite ratio can still
        // leave samples above full scale. Round off those peaks before metering.
        peakScale = context.createGain();
        peakScale.gain.value = 1 / PEAK_CURVE_RANGE;
        peakShaper = context.createWaveShaper();
        peakShaper.curve = masterPeakCurve;
        tail.connect(peakScale);
        peakScale.connect(peakShaper);
        tail = peakShaper;
      }
      if (typeof context.createAnalyser === 'function') {
        analyser = context.createAnalyser();
        analyser.fftSize = METER_FFT_SIZE;
        tail.connect(analyser);
        analyser.connect(context.destination);
        if (typeof context.createChannelSplitter === 'function') {
          const sink = this.ensureMeterSink(context, analyser);
          if (sink) this.masterTaps = this.connectStereoMeter(context, tail, sink, masterTapNodes);
        }
        this.masterAnalyser = analyser;
        if (!this.masterTaps.length) this.masterMeterBuffer = new Float32Array(METER_FFT_SIZE);
      } else {
        tail.connect(context.destination);
      }
      this.context = context;
      this.master = master;
      this.limiter = limiter;
      this.peakScale = peakScale;
      this.peakShaper = peakShaper;
      this.masterTapNodes = masterTapNodes;
      return { context, master };
    } catch {
      for (const node of [
        analyser,
        peakShaper,
        peakScale,
        limiter,
        master,
        this.meterSink,
        ...masterTapNodes,
      ] as Array<AudioNode | null>) {
        try {
          node?.disconnect();
        } catch {
          // A partially built node list is allowed to already be detached.
        }
      }
      this.masterAnalyser = null;
      this.masterMeterBuffer = null;
      this.masterTaps = [];
      this.meterSink = null;
      this.webAudioBlocked = true;
      return null;
    }
  }

  /** Creates one persistent gain -> meter taps bus feeding the master gain. */
  private createBus(gainValue: number): MeterBus | null {
    const setup = this.ensureMaster();
    if (!setup) return null;
    const { context, master } = setup;
    let gain: GainNode | null = null;
    const extra: AudioNode[] = [];
    try {
      gain = context.createGain();
      gain.gain.value = Math.max(0, finite(gainValue));
      if (this.meterSink) {
        gain.connect(master);
        const taps = this.connectStereoMeter(context, gain, this.meterSink, extra);
        return { gain, taps, extra };
      }
      const taps: MeterBus['taps'] = [];
      if (typeof context.createAnalyser === 'function') {
        // Contexts without a splitter keep the historical single analyser.
        const analyser = context.createAnalyser();
        analyser.fftSize = METER_FFT_SIZE;
        gain.connect(analyser);
        analyser.connect(master);
        extra.push(analyser);
        taps.push({ analyser, buffer: new Float32Array(METER_FFT_SIZE) });
      } else {
        gain.connect(master);
      }
      return { gain, taps, extra };
    } catch {
      for (const node of [gain, ...extra] as Array<AudioNode | null>) {
        try {
          node?.disconnect();
        } catch {
          // Already detached.
        }
      }
      return null;
    }
  }

  private connectStereoMeter(
    context: AudioContext,
    source: AudioNode,
    sink: GainNode,
    owned: AudioNode[],
  ): MeterBus['taps'] {
    const splitter = context.createChannelSplitter(2);
    owned.push(splitter);
    source.connect(splitter);
    const taps: MeterBus['taps'] = [];
    for (let index = 0; index < 2; index += 1) {
      const analyser = context.createAnalyser();
      owned.push(analyser);
      analyser.fftSize = METER_FFT_SIZE;
      splitter.connect(analyser, index);
      analyser.connect(sink);
      taps.push({ analyser, buffer: new Float32Array(METER_FFT_SIZE) });
    }
    return taps;
  }

  /** One silent gain shared by every tap so the analysers stay processed. */
  private ensureMeterSink(context: AudioContext, output: AnalyserNode): GainNode | null {
    if (this.meterSink) return this.meterSink;
    try {
      const sink = context.createGain();
      sink.gain.value = 0;
      // Meeting the audible path at the final analyser also lets a meter tap
      // that already passed the limiter stay outside a feedback cycle.
      sink.connect(output);
      this.meterSink = sink;
      return sink;
    } catch {
      return null;
    }
  }

  /** One bus per local track id; reused by every clip of that track. */
  private ensureTrackBus(trackId: string): MeterBus | null {
    const existing = this.trackBuses.get(trackId);
    if (existing) return existing;
    const audible = !this.local || this.trackAudible.has(trackId);
    const bus = this.createBus(audible ? dbToGain(this.trackGains.get(trackId) ?? 0) : 0);
    if (bus) this.trackBuses.set(trackId, bus);
    return bus;
  }

  /** One bus per fixed global channel, kept across page navigation. */
  private ensureChannelBus(channel: GlobalAudioChannel): MeterBus | null {
    const existing = this.channelBuses.get(channel);
    if (existing) return existing;
    const bus = this.createBus(this.channelPreview[channel] ? 1 : 0);
    if (bus) this.channelBuses.set(channel, bus);
    return bus;
  }

  /** Disconnects and forgets every bus in one registry. */
  private releaseBuses(buses: Map<string, MeterBus>): void {
    for (const bus of buses.values()) {
      for (const node of [bus.gain, ...bus.extra] as AudioNode[]) {
        try {
          node.disconnect();
        } catch {
          // Already detached.
        }
      }
    }
    buses.clear();
  }

  private supportsWebAudio(url: string): boolean {
    if (this.webAudioBlocked || this.options.mode === 'element') return false;
    const globalAudio = globalThis as unknown as {
      AudioContext?: unknown;
      webkitAudioContext?: unknown;
    };
    const hasContext =
      this.options.mode === 'webaudio' ||
      Boolean(globalAudio.AudioContext ?? globalAudio.webkitAudioContext);
    const protocol = typeof location === 'undefined' ? undefined : (location as Location).protocol;
    return shouldUseWebAudio(protocol, url, hasContext);
  }

  private createElement(url: string, loop: boolean, rate: number): HTMLAudioElement {
    const element = (this.options.createAudio ?? defaultCreateAudio)(url);
    // Cross-origin only helps schemes that actually expose CORS (the Electron
    // book-asset scheme). A relative file:// export asset must stay plain so the
    // HTMLAudio fallback keeps playing instead of failing an opaque CORS check.
    if (this.supportsWebAudio(url)) element.crossOrigin = 'anonymous';
    element.src = url;
    element.loop = loop;
    element.preload = 'auto';
    if (rate !== 1) element.playbackRate = rate;
    element.muted = this.muted;
    // The HTMLAudio fallback needs a silent start until the sampled envelope is
    // applied below; a media-element source ignores this volume on Web Audio.
    if (!this.supportsWebAudio(url)) element.volume = 0;
    return element;
  }

  private startClipVoice(
    session: LocalSession,
    clip: AudioClip,
    start: number,
    end: number,
    offset: number,
    trackGainDb: number,
  ): void {
    const project = this.project;
    if (!project) return;
    const asset = project.assets.find((item) => item.id === clip.assetId);
    if (!asset) return;
    const url = this.options.resolveAssetUrl(project, asset.id);
    if (!url) return;
    const element = this.createElement(url, clip.loop, session.rate);
    const assetLength = asset.duration && asset.duration > 0 ? asset.duration : 0;
    const seekOffset =
      offset > 0 ? (clip.loop && assetLength > 0 ? offset % assetLength : offset) : 0;
    try {
      element.currentTime = seekOffset;
    } catch {
      // Some media rejects a seek before metadata; loadedmetadata retries below.
    }
    const voice: Voice = {
      kind: 'clip',
      element,
      nodes: null,
      gain: 1,
      ramp: null,
      originPageTime: start,
      originNow: session.startedAt + (start - session.from) / session.rate,
      rate: session.rate,
      clip,
      trackGainDb,
      channel: null,
      endPageTime: Number.isFinite(end) ? end : null,
      stopAt: null,
      stopTimer: null,
    };
    if (
      seekOffset > 0 &&
      element.readyState === 0 &&
      typeof element.addEventListener === 'function'
    ) {
      element.addEventListener(
        'loadedmetadata',
        () => {
          if (!this.clips.has(voice)) return;
          const elapsed = (this.now() - voice.originNow) * voice.rate;
          let target = seekOffset + Math.max(0, elapsed);
          if (clip.loop) {
            const mediaLength =
              assetLength > 0
                ? assetLength
                : Number.isFinite(element.duration) && element.duration > 0
                  ? element.duration
                  : 0;
            if (mediaLength > 0) target = target % mediaLength;
          }
          if (Math.abs(element.currentTime - target) > 0.05) {
            try {
              element.currentTime = target;
            } catch {
              // Ignore unseekable media.
            }
          }
        },
        { once: true },
      );
    }
    this.connectVoice(voice, url);
    this.applyElementMute(voice);
    this.clips.add(voice);
    if (Number.isFinite(end)) {
      const delay = Math.max(0, ((end - start) * 1000) / session.rate + 20);
      voice.stopTimer = setTimeout(() => {
        voice.stopTimer = null;
        if (this.clips.has(voice)) this.stopVoice(voice);
      }, delay);
      session.timers.add(voice.stopTimer);
    }
    // Apply the sampled fade/gain before play so a silent head never leaks one
    // full-volume frame in the file:// element fallback.
    this.applyClipSample(voice, start);
    element.play().catch(() => {
      if (!this.disposed) this.options.onError?.('无法播放素材：' + asset.name);
    });
    this.scheduleTick();
  }

  /**
   * The Web Audio graph applies the track fader with its own TrackGainNode.
   * The HTMLAudio fallback has no node graph, so the fader is folded into the
   * sampled element volume there. Applying it in both places would double it.
   */
  private sampleLocalVoice(voice: Voice, pageTime: number) {
    if (!voice.clip) return null;
    return sampleAudioClip(
      voice.clip,
      pageTime,
      voice.nodes ? undefined : { trackGainDb: voice.trackGainDb, maxPreFadeGain: 1 },
    );
  }

  private applyClipSample(voice: Voice, pageTime: number): void {
    const sampled = this.sampleLocalVoice(voice, pageTime);
    if (!sampled) return;
    this.setVoiceGain(voice, sampled.gain);
    this.setVoicePan(voice, sampled.pan);
  }

  /**
   * Routes one voice: source/filter/pan -> clip gain -> shared bus -> master.
   * The bus owns the track fader (or the channel preview), so a fader move never
   * rebuilds a voice. One-shots without a track go straight to the master.
   */
  private connectVoice(voice: Voice, url: string): void {
    if (!this.supportsWebAudio(url)) return;
    const setup = this.ensureMaster();
    if (!setup) return;
    const { context, master } = setup;
    const created = new Set<AudioNode>();
    try {
      const source = context.createMediaElementSource(voice.element);
      created.add(source);
      const { output, extraNodes } = this.connectFilter(context, source, voice.clip?.filter);
      created.add(output);
      for (const node of extraNodes) created.add(node);
      const panner =
        typeof context.createStereoPanner === 'function' ? context.createStereoPanner() : null;
      const clipGain = context.createGain();
      created.add(clipGain);
      let tail: AudioNode = output;
      if (panner) {
        created.add(panner);
        tail.connect(panner);
        tail = panner;
      }
      tail.connect(clipGain);
      const bus = voice.channel
        ? this.ensureChannelBus(voice.channel)
        : voice.clip
          ? this.ensureTrackBus(voice.clip.trackId)
          : null;
      if (bus) clipGain.connect(bus.gain);
      else clipGain.connect(master);
      clipGain.gain.value = 0;
      voice.nodes = { source, output, extraNodes, panner, clipGain };
    } catch {
      // File-based export folders cannot own media through Web Audio: keep the
      // plain element and drive its volume envelope instead of going silent.
      for (const node of created) {
        try {
          node.disconnect();
        } catch {
          // Partially built graphs may already be detached.
        }
      }
      this.webAudioBlocked = true;
      voice.nodes = null;
    }
  }

  private connectFilter(
    context: AudioContext,
    source: AudioNode,
    filter: AudioFilter | undefined,
  ): { output: AudioNode; extraNodes: AudioNode[] } {
    if (!filter || filter.enabled === false || filter.type === 'none' || filter.mix <= 0)
      return { output: source, extraNodes: [] };
    const mix = clamp(filter.mix, 0, 1);
    if (filter.type === 'reverb') {
      const output = context.createGain();
      const dry = context.createGain();
      const wet = context.createGain();
      const delay = context.createDelay(1);
      const feedback = context.createGain();
      dry.gain.value = 1;
      wet.gain.value = mix * 0.45;
      delay.delayTime.value = 0.12 + mix * 0.16;
      feedback.gain.value = 0.16 + mix * 0.24;
      source.connect(dry);
      dry.connect(output);
      source.connect(delay);
      delay.connect(wet);
      wet.connect(output);
      delay.connect(feedback);
      feedback.connect(delay);
      return { output, extraNodes: [dry, wet, delay, feedback] };
    }
    const biquad = context.createBiquadFilter();
    if (filter.type === 'muffled') {
      biquad.type = 'lowpass';
      biquad.frequency.value = mixToCutoff(mix);
      biquad.Q.value = 0.7;
    } else {
      biquad.type = 'bandpass';
      biquad.frequency.value = 1700;
      biquad.Q.value = 0.7 + mix * 5.3;
    }
    source.connect(biquad);
    return { output: biquad, extraNodes: [] };
  }

  private setVoiceGain(voice: Voice, gain: number): void {
    voice.gain = Math.max(0, finite(gain));
    if (voice.nodes && this.context)
      voice.nodes.clipGain.gain.setTargetAtTime(voice.gain, this.context.currentTime, 0.02);
    else voice.element.volume = clamp(voice.gain, 0, 1);
  }

  private setVoicePan(voice: Voice, pan: number): void {
    if (!voice.nodes?.panner || !this.context) return;
    voice.nodes.panner.pan.setTargetAtTime(
      clamp(finite(pan), -1, 1),
      this.context.currentTime,
      0.02,
    );
  }

  private applyElementMute(voice: Voice): void {
    // The Web Audio path mutes through the master gain / channel bus / track bus,
    // so only a plain element fallback also needs element-level channel/track mute.
    const previewMuted =
      voice.nodes === null && voice.channel !== null && !this.channelPreview[voice.channel];
    const trackMuted =
      voice.nodes === null &&
      voice.channel === null &&
      Boolean(voice.clip?.trackId) &&
      this.local !== null &&
      !this.trackAudible.has(voice.clip!.trackId);
    voice.element.muted = this.muted || previewMuted || trackMuted;
  }

  private applyGlobalPage(page: Page, inherited: boolean): void {
    const project = this.project;
    if (!project) return;
    for (const channel of CHANNELS) {
      const slot: PageGlobalAudioSlot = page.globalAudio?.[channel] ?? {};
      let cue = slot.cueId
        ? (project.audioCues.find((item) => item.id === slot.cueId && item.channel === channel) ??
          null)
        : null;
      if (!cue && inherited) {
        const resolution = resolvePageGlobalAudio(project, page.id, channel);
        if (resolution.kind === 'direct' || resolution.kind === 'inherited') cue = resolution.cue;
        else if (resolution.kind === 'ambiguous') cue = resolution.candidates[0]?.cue ?? null;
      }
      if (inherited && !cue && slot.override !== 'ignore') {
        // A single-page preview is resolved from the current graph. A card
        // removed during editing cannot keep playing as if it were inherited.
        this.fadeOutChannel(channel, 0.25);
        this.channels[channel] = { voice: null, cueId: null, assetId: null, baseDb: 0 };
        continue;
      }
      this.settleChannel(channel, slot, cue);
    }
  }

  private settleChannel(
    channel: GlobalAudioChannel,
    slot: PageGlobalAudioSlot,
    cue: AudioCue | null,
  ): void {
    if (slot.override === 'ignore') {
      this.fadeOutChannel(channel, 0.5);
      this.channels[channel] = { voice: null, cueId: null, assetId: null, baseDb: 0 };
      return;
    }
    if (cue) {
      if (cue.mode === 'stop') {
        this.fadeOutChannel(channel, cue.fadeOut);
        this.channels[channel] = { voice: null, cueId: cue.id, assetId: null, baseDb: 0 };
        return;
      }
      const previewDuck = this.globalDuckPreview[channel];
      const duckOffset =
        previewDuck !== undefined
          ? previewDuck
          : slot.override === 'duck'
            ? (slot.duckDb ?? -8)
            : 0;
      const targetDb = cue.volumeDb + duckOffset;
      const targetGain = dbToGain(targetDb);
      const state = this.channels[channel];
      if (state.voice && state.assetId === cue.assetId) {
        state.cueId = cue.id;
        state.baseDb = cue.volumeDb;
        state.voice.element.loop = cue.loop;
        this.rampVoice(state.voice, targetGain, 0.25);
        return;
      }
      if (!cue.assetId) return;
      const previous = state.voice;
      if (previous) this.fadeOutVoice(previous, cue.crossfade);
      const voice = this.startGlobalVoice(cue, 0);
      if (!voice) {
        this.channels[channel] = { voice: null, cueId: null, assetId: null, baseDb: 0 };
        return;
      }
      this.rampVoice(voice, targetGain, previous ? cue.crossfade : cue.fadeIn);
      this.channels[channel] = {
        voice,
        cueId: cue.id,
        assetId: cue.assetId,
        baseDb: cue.volumeDb,
      };
      return;
    }
    const state = this.channels[channel];
    if (!state.voice) return;
    const previewDuck = this.globalDuckPreview[channel];
    const duck = slot.override === 'duck';
    const targetDb =
      state.baseDb + (previewDuck !== undefined ? previewDuck : duck ? (slot.duckDb ?? -8) : 0);
    this.rampVoice(state.voice, dbToGain(targetDb), 0.25);
  }

  private startGlobalVoice(cue: AudioCue, startGain: number): Voice | null {
    const project = this.project;
    if (!project || !cue.assetId) return null;
    const asset = project.assets.find((item) => item.id === cue.assetId);
    if (!asset) return null;
    const url = this.options.resolveAssetUrl(project, asset.id);
    if (!url) return null;
    const element = this.createElement(url, cue.loop, 1);
    element.currentTime = 0;
    const voice: Voice = {
      kind: 'global',
      element,
      nodes: null,
      gain: startGain,
      ramp: null,
      originPageTime: 0,
      originNow: this.now(),
      rate: 1,
      clip: null,
      trackGainDb: 0,
      channel: cue.channel,
      endPageTime: null,
      stopAt: null,
      stopTimer: null,
    };
    this.connectVoice(voice, url);
    this.applyElementMute(voice);
    this.setVoiceGain(voice, startGain);
    this.globals.add(voice);
    element.onended = () => {
      if (this.channels[cue.channel].voice === voice)
        this.channels[cue.channel] = { voice: null, cueId: null, assetId: null, baseDb: 0 };
      this.stopVoice(voice);
    };
    element.play().catch(() => {
      if (!this.disposed) this.options.onError?.('部分音频无法播放，请检查素材。');
    });
    this.scheduleTick();
    return voice;
  }

  private rampVoice(voice: Voice, target: number, duration: number): void {
    const now = this.now();
    // Under HTMLAudio fallback (file://), cap the pre-ramp endpoints to 1.0 so
    // +15 dB fade-ins/fade-outs/crossfades ramp smoothly across their full span.
    const rawFrom = this.currentGain(voice, now);
    const from = voice.nodes ? rawFrom : clamp(rawFrom, 0, 1);
    const goal = voice.nodes ? Math.max(0, finite(target)) : clamp(finite(target), 0, 1);
    const seconds = Math.max(0, finite(duration));
    if (seconds <= 0.001) {
      voice.ramp = null;
      this.setVoiceGain(voice, goal);
      return;
    }
    voice.ramp = { from, to: goal, start: now, duration: seconds };
    this.scheduleTick();
  }

  private fadeOutVoice(voice: Voice, duration: number): void {
    this.rampVoice(voice, 0, duration);
    voice.stopAt = this.now() + Math.max(0, finite(duration)) + 0.02;
    if (voice.stopTimer) clearTimeout(voice.stopTimer);
    voice.stopTimer = setTimeout(
      () => {
        voice.stopTimer = null;
        voice.stopAt = null;
        this.stopVoice(voice);
      },
      Math.max(0, finite(duration)) * 1000 + 20,
    );
    this.scheduleTick();
  }

  private fadeOutChannel(channel: GlobalAudioChannel, duration: number): void {
    const voice = this.channels[channel].voice;
    if (voice) this.fadeOutVoice(voice, duration);
  }

  private currentGain(voice: Voice, now: number): number {
    if (!voice.ramp) return voice.gain;
    const { from, to, start, duration } = voice.ramp;
    if (now <= start) return from;
    if (now >= start + duration) return to;
    return from + (to - from) * ((now - start) / duration);
  }

  private applyRamp(voice: Voice, now: number): void {
    if (!voice.ramp) return;
    const gain = this.currentGain(voice, now);
    if (now >= voice.ramp.start + voice.ramp.duration) voice.ramp = null;
    this.setVoiceGain(voice, gain);
  }

  private stopVoice(voice: Voice): void {
    if (voice.stopTimer) {
      clearTimeout(voice.stopTimer);
      voice.stopTimer = null;
    }
    voice.element.onended = null;
    voice.stopAt = null;
    this.clips.delete(voice);
    this.globals.delete(voice);
    if (voice.nodes && this.context) {
      const nodes: Array<AudioNode | null> = [
        voice.nodes.source,
        voice.nodes.output,
        ...voice.nodes.extraNodes,
        voice.nodes.panner,
        voice.nodes.clipGain,
      ];
      for (const node of nodes) {
        if (!node) continue;
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      voice.nodes = null;
    }
    try {
      voice.element.pause();
      voice.element.currentTime = 0;
      voice.element.removeAttribute('src');
      voice.element.load();
    } catch {
      // Detached test doubles and closed windows are allowed here.
    }
    this.stopTickIfIdle();
  }

  private hasPumpWork(): boolean {
    if (this.globals.size > 0) return true;
    for (const voice of this.clips) {
      if (voice.clip !== null) return true;
    }
    return false;
  }

  private scheduleTick(): void {
    if (this.disposed || this.options.autoTick === false || this.tickScheduled) return;
    if (!this.hasPumpWork()) return;
    this.tickScheduled = true;
    if (typeof requestAnimationFrame === 'function') {
      this.frame = requestAnimationFrame(this.onFrame);
    } else {
      this.timer = setTimeout(this.onFrame, 50);
    }
  }

  private readonly onFrame = (): void => {
    this.tickScheduled = false;
    this.frame = null;
    this.timer = null;
    this.pump();
    if (this.hasPumpWork()) this.scheduleTick();
  };

  private stopTickIfIdle(): void {
    if (this.hasPumpWork()) return;
    if (this.frame !== null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(this.frame);
    if (this.timer) clearTimeout(this.timer);
    this.frame = null;
    this.timer = null;
    this.tickScheduled = false;
  }
}

/** Resolves the cue an editor preview should audition for one page/channel. */
export function editorPreviewCue(
  project: Project,
  page: Page,
  channel: GlobalAudioChannel,
): AudioCue | null {
  const resolution = resolvePageGlobalAudio(project, page.id, channel);
  if (resolution.kind === 'direct' || resolution.kind === 'inherited') return resolution.cue;
  if (resolution.kind === 'ambiguous') return resolution.candidates[0]?.cue ?? null;
  return null;
}

/** Reads an event detail that may be a boolean or { enabled }. */
export function globalAudioPreviewEnabled(detail: unknown): boolean | null {
  if (typeof detail === 'boolean') return detail;
  if (detail && typeof detail === 'object' && 'enabled' in detail) {
    const enabled = (detail as { enabled?: unknown }).enabled;
    if (typeof enabled === 'boolean') return enabled;
  }
  return null;
}
