import type { Page, Project } from '../core/project';
import { AudioPlaybackEngine } from '../player/audio-engine';
import { assetURL } from './api';

/**
 * Sound for the timeline transport. Delegates to the shared playback engine so
 * clip fades, dB keyframes, pan, filters and track faders sound the same in the
 * stage preview, the reader and the exported work.
 *
 * The wrapper keeps the historical signature (and its `stop` callback) for
 * callers that only need page-local audio.
 */
export function playTimelineSound(
  project: Project,
  page: Page,
  from: number,
  report: (message: string) => void,
  rate = 1,
) {
  const engine = new AudioPlaybackEngine({
    resolveAssetUrl: assetURL,
    onError: report,
  });
  engine.setProject(project);
  engine.startLocal(page, from, rate);
  return () => engine.dispose();
}
