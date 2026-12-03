/**
 * Session contract between the page timeline's "listen to global audio while
 * previewing" switch and the playback runtime (usePagePlayback / audio engine).
 *
 * The switch is authoring-only: it never writes project data. The runtime can
 * either read the persisted value when it starts a preview or subscribe to the
 * window event and react immediately. The timeline updates both, so a runtime
 * integration can choose the cheaper of the two without a private import cycle.
 */
import { GLOBAL_AUDIO_PREVIEW_EVENT } from '../player/audio-engine';

// Keep the session event identical to the playback runtime's contract instead
// of defining a second spelling that can drift.
export { GLOBAL_AUDIO_PREVIEW_EVENT };
export const GLOBAL_AUDIO_PREVIEW_STORAGE_KEY = 'ubfoldia.audio.globalPreviewEnabled';

type PreviewDetail = { enabled: boolean };

export function readGlobalAudioPreviewEnabled(): boolean {
  try {
    const stored = globalThis.localStorage?.getItem(GLOBAL_AUDIO_PREVIEW_STORAGE_KEY);
    if (stored === 'false') return false;
    if (stored === 'true') return true;
  } catch {
    // Storage can be unavailable in hardened renderers; default to listening.
  }
  return true;
}

export function setGlobalAudioPreviewEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  try {
    globalThis.localStorage?.setItem(GLOBAL_AUDIO_PREVIEW_STORAGE_KEY, String(next));
  } catch {
    // The in-panel state still changes if persistence is unavailable.
  }
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<PreviewDetail>(GLOBAL_AUDIO_PREVIEW_EVENT, { detail: { enabled: next } }),
  );
}

export function subscribeGlobalAudioPreview(listener: (enabled: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<PreviewDetail>).detail;
    listener(detail?.enabled ?? readGlobalAudioPreviewEnabled());
  };
  window.addEventListener(GLOBAL_AUDIO_PREVIEW_EVENT, handler);
  return () => window.removeEventListener(GLOBAL_AUDIO_PREVIEW_EVENT, handler);
}
