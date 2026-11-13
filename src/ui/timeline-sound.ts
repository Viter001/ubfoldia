import type { Page, Project } from '../core/project';
import { assetURL } from './api';

/** Sound for timeline transport, including starting partway through an existing clip. */
export function playTimelineSound(
  project: Project,
  page: Page,
  from: number,
  report: (message: string) => void,
) {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const voices: HTMLAudioElement[] = [];
  let stopped = false;
  for (const lane of ['music', 'voice'] as const) {
    const track = page[lane];
    if (!track) continue;
    const asset = project.assets.find((item) => item.id === track.assetId);
    if (!asset) continue;
    const offset = Math.max(0, from - track.startAt);
    if (lane === 'voice' && asset.duration && offset >= asset.duration) continue;
    const start = () => {
      if (stopped) return;
      const sound = new Audio(assetURL(project, asset.id));
      voices.push(sound);
      sound.loop = lane === 'music';
      sound.volume = track.volume;
      if (offset > 0)
        sound.currentTime = sound.loop && asset.duration ? offset % asset.duration : offset;
      void sound.play().catch(() => {
        if (!stopped) report('无法播放素材：' + asset.name);
      });
    };
    if (track.startAt <= from) start();
    else timers.push(setTimeout(start, (track.startAt - from) * 1000));
  }
  return () => {
    stopped = true;
    timers.forEach(clearTimeout);
    for (const sound of voices) {
      sound.pause();
      sound.removeAttribute('src');
      sound.load();
    }
  };
}
