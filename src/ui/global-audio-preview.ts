/**
 * Session contract between the page timeline / mixer preview switches and the
 * playback runtime (usePagePlayback / audio engine).
 *
 * The switches are authoring-only: they never write project data. M1.3 keeps one
 * persisted legacy switch (`ubfoldia.audio.globalPreviewEnabled`) for older
 * builds and adds a per-channel state so BGM and ambience can be listened to
 * independently. Both are derived from and kept in sync with the same store.
 */
import { useEffect, useState } from 'react';
import type { GlobalAudioChannel } from '../core/project';
import {
  GLOBAL_AUDIO_PREVIEW_ALIAS,
  GLOBAL_AUDIO_PREVIEW_EVENT,
  GLOBAL_AUDIO_PREVIEW_TOGGLE_EVENT,
  globalAudioPreviewEnabled,
} from '../player/audio-engine';

// Keep the session event identical to the playback runtime's contract instead
// of defining a second spelling that can drift.
export { GLOBAL_AUDIO_PREVIEW_EVENT };
export const GLOBAL_AUDIO_PREVIEW_STORAGE_KEY = 'ubfoldia.audio.globalPreviewEnabled';
export const GLOBAL_AUDIO_CHANNEL_PREVIEW_STORAGE_KEY = 'ubfoldia.audio.channelPreview.v1';

/** Audit-only session value: never part of the project or the undo stack. */
export type GlobalChannelPreview = Record<GlobalAudioChannel, boolean>;

const CHANNELS: readonly GlobalAudioChannel[] = ['bgm', 'ambience'];
const listeners = new Set<(state: GlobalChannelPreview) => void>();
let cached: GlobalChannelPreview | null = null;
let bridged = false;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function normalize(state: Partial<GlobalChannelPreview>): GlobalChannelPreview {
  return { bgm: state.bgm !== false, ambience: state.ambience !== false };
}

function readPersisted(): GlobalChannelPreview {
  const store = storage();
  let channelKey: string | null | undefined;
  let legacy: boolean;
  try {
    channelKey = store?.getItem(GLOBAL_AUDIO_CHANNEL_PREVIEW_STORAGE_KEY);
    legacy = store?.getItem(GLOBAL_AUDIO_PREVIEW_STORAGE_KEY) !== 'false';
  } catch {
    return { bgm: true, ambience: true };
  }
  if (channelKey) {
    try {
      const parsed = JSON.parse(channelKey) as Partial<GlobalChannelPreview>;
      if (typeof parsed === 'object' && parsed) return normalize(parsed);
    } catch {
      // A corrupt payload falls back to the legacy switch below.
    }
  }
  // The legacy total switch defaulted to listening; -false- meant "mute both".
  return { bgm: legacy, ambience: legacy };
}

function notify(next: GlobalChannelPreview) {
  for (const listener of [...listeners]) listener(next);
}

function persist(next: GlobalChannelPreview) {
  const store = storage();
  try {
    store?.setItem(GLOBAL_AUDIO_CHANNEL_PREVIEW_STORAGE_KEY, JSON.stringify(next));
    const uniform = next.bgm === next.ambience ? next.bgm : null;
    if (uniform === null) store?.removeItem(GLOBAL_AUDIO_PREVIEW_STORAGE_KEY);
    else store?.setItem(GLOBAL_AUDIO_PREVIEW_STORAGE_KEY, String(uniform));
  } catch {
    // The in-session state still changes if persistence is unavailable.
  }
}

/** Applies one normalized snapshot, notifies surfaces and mirrors the legacy event. */
function emit(next: GlobalChannelPreview): GlobalChannelPreview {
  const previous = cached ?? readPersisted();
  const safe = normalize(next);
  if (safe.bgm === previous.bgm && safe.ambience === previous.ambience) return previous;
  cached = safe;
  persist(safe);
  notify(safe);
  if (typeof window !== 'undefined') {
    const uniform = safe.bgm === safe.ambience ? safe.bgm : null;
    if (uniform !== null)
      window.dispatchEvent(
        new CustomEvent<{ enabled: boolean }>(GLOBAL_AUDIO_PREVIEW_EVENT, {
          detail: { enabled: uniform },
        }),
      );
  }
  return safe;
}

/** Current per-channel listening state; reading never creates an AudioContext. */
export function readGlobalChannelPreview(): GlobalChannelPreview {
  if (cached) return cached;
  cached = readPersisted();
  bridgeLegacyEvents();
  return cached;
}

/** Legacy summary: true while at least one global channel is auditioned. */
export function readGlobalAudioPreviewEnabled(): boolean {
  const state = readGlobalChannelPreview();
  return state.bgm || state.ambience;
}

/** One channel switch (authoring only). */
export function setGlobalChannelPreview(
  channel: GlobalAudioChannel,
  enabled: boolean,
): GlobalChannelPreview {
  const current = readGlobalChannelPreview();
  return emit({ ...current, [channel]: Boolean(enabled) });
}

/** Both channels at once; the legacy total switch maps onto this. */
export function setAllGlobalChannelPreview(enabled: boolean): GlobalChannelPreview {
  return emit({ bgm: Boolean(enabled), ambience: Boolean(enabled) });
}

/** Flips one channel; the legacy global toggle flips both together. */
export function toggleGlobalChannelPreview(channel: GlobalAudioChannel): GlobalChannelPreview {
  const current = readGlobalChannelPreview();
  return emit({ ...current, [channel]: !current[channel] });
}

/** Legacy API kept for older callers and tests. */
export function setGlobalAudioPreviewEnabled(enabled: boolean): void {
  setAllGlobalChannelPreview(enabled);
}

/** Subscribes to the shared per-channel state; returns an unsubscribe function. */
export function subscribeGlobalChannelPreview(
  listener: (state: GlobalChannelPreview) => void,
): () => void {
  readGlobalChannelPreview();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Legacy subscription kept for the timeline's single-switch callers. */
export function subscribeGlobalAudioPreview(listener: (enabled: boolean) => void): () => void {
  return subscribeGlobalChannelPreview((state) => listener(state.bgm || state.ambience));
}

/**
 * Bridges the legacy window events (a single switch, its alias and the toggle)
 * onto the per-channel state so older surfaces, other windows and persisted
 * defaults all stay consistent.
 */
function bridgeLegacyEvents() {
  if (bridged || typeof window === 'undefined') return;
  if (typeof window.addEventListener !== 'function') return;
  bridged = true;
  const apply = (enabled: boolean | null, toggle: boolean) => {
    if (toggle) {
      const current = readGlobalChannelPreview();
      const next = current.bgm || current.ambience ? false : true;
      emit({ bgm: next, ambience: next });
      return;
    }
    if (enabled === null) return;
    emit({ bgm: enabled, ambience: enabled });
  };
  const onLegacy = (event: Event) =>
    apply(globalAudioPreviewEnabled((event as CustomEvent).detail), false);
  const onToggle = () => apply(null, true);
  window.addEventListener(GLOBAL_AUDIO_PREVIEW_EVENT, onLegacy);
  window.addEventListener(GLOBAL_AUDIO_PREVIEW_ALIAS, onLegacy);
  window.addEventListener(GLOBAL_AUDIO_PREVIEW_TOGGLE_EVENT, onToggle);
}

/** React binding shared by the timeline heads and the mixer strips. */
export function useGlobalChannelPreview(): [
  GlobalChannelPreview,
  (channel: GlobalAudioChannel) => void,
] {
  const [state, setState] = useState(readGlobalChannelPreview);
  useEffect(() => subscribeGlobalChannelPreview(setState), []);
  return [state, toggleGlobalChannelPreview];
}

/** Every channel key, in the order the timeline and mixer render them. */
export { CHANNELS as GLOBAL_AUDIO_PREVIEW_CHANNELS };
