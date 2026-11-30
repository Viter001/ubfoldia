import type { Page, Project } from '../core/project';
import { assetURL } from './api';

/** Sound for timeline transport, including starting partway through existing cues. */
export function playTimelineSound(
  project: Project,
  page: Page,
  from: number,
  report: (message: string) => void,
  rate = 1,
) {
  const playbackRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const voices: HTMLAudioElement[] = [];
  let stopped = false;
  const audibleTracks = new Set(
    page.audioTracks.filter((track) => !track.muted).map((track) => track.id),
  );
  const clips = [...page.audioClips];
  // Keep the old single-cue fields working for pages that have not been saved
  // through the new model yet; validation migrates them on the next open.
  if (page.music)
    clips.push({
      id: 'legacy-music',
      trackId: '',
      assetId: page.music.assetId,
      startAt: page.music.startAt,
      duration: project.assets.find((a) => a.id === page.music?.assetId)?.duration ?? 5,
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
      duration: project.assets.find((a) => a.id === page.voice?.assetId)?.duration ?? 5,
      offset: 0,
      volume: page.voice.volume,
      loop: false,
      enabled: true,
      groupId: null,
    });

  for (const clip of clips) {
    if (clip.enabled === false || (clip.trackId && !audibleTracks.has(clip.trackId))) continue;
    const asset = project.assets.find((item) => item.id === clip.assetId);
    if (!asset) continue;
    const start = Math.max(from, clip.startAt);
    const end = clip.untilPageExit ? Infinity : clip.startAt + clip.duration;
    if (start >= end) continue;
    const offset = clip.offset + (start - clip.startAt);
    if (!clip.loop && asset.duration && offset >= asset.duration) continue;
    const fire = () => {
      if (stopped) return;
      const sound = new Audio(assetURL(project, asset.id));
      voices.push(sound);
      sound.loop = clip.loop;
      sound.volume = clip.volume;
      sound.playbackRate = playbackRate;
      const assetLength = asset.duration && asset.duration > 0 ? asset.duration : 0;
      if (offset > 0)
        sound.currentTime = clip.loop && assetLength > 0 ? offset % assetLength : offset;
      void sound.play().catch(() => {
        if (!stopped) report('无法播放素材：' + asset.name);
      });
      // Every finite cue stops at its clip end; legacy music holds until exit.
      if (Number.isFinite(end))
        timers.push(
          setTimeout(
            () => {
              sound.pause();
            },
            Math.max(0, ((end - start) * 1000) / playbackRate + 20),
          ),
        );
    };
    if (start <= from) fire();
    else timers.push(setTimeout(fire, ((start - from) * 1000) / playbackRate));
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
