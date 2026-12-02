import { useCallback, useEffect, useRef, useState } from 'react';
import type { Project } from '../core/project';
import { assetURL } from './api';

export function useAudition(project: Project | null, onError: (message: string) => void) {
  const current = useRef<{ id: string; audio: HTMLAudioElement } | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const stop = useCallback(() => {
    const previous = current.current;
    if (!previous) return;
    current.current = null;
    previous.audio.onended = null;
    previous.audio.onerror = null;
    previous.audio.pause();
    previous.audio.removeAttribute('src');
    previous.audio.load();
    setPlayingId(null);
  }, []);
  const play = useCallback(
    (id: string) => {
      stop();
      if (!project) return;
      const audio = new Audio(assetURL(project, id));
      current.current = { id, audio };
      setPlayingId(id);
      function fail() {
        if (current.current?.audio !== audio) return;
        stop();
        onError('无法试听此素材，请检查文件。');
      }
      audio.onended = () => {
        if (current.current?.audio === audio) stop();
      };
      audio.onerror = fail;
      void audio.play().catch(fail);
    },
    [project, onError, stop],
  );
  const toggle = useCallback(
    (id: string) => {
      if (current.current?.id === id) stop();
      else play(id);
    },
    [play, stop],
  );
  useEffect(() => stop, [stop, project?.id]);
  return { playingId, play, toggle, stop };
}
