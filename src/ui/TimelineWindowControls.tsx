import { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
export const TimelineWindowContext = createContext<{
  compactHost: HTMLElement | null;
  detached: boolean;
  detach: () => void;
  dock: () => void;
} | null>(null);

export function TimelineWindowControls({
  time,
  duration,
  playing,
  toggle,
  seek,
}: {
  time: number;
  duration: number;
  playing: boolean;
  toggle: () => void;
  seek: (time: number) => void;
}) {
  const windowState = useContext(TimelineWindowContext);
  if (!windowState) return null;
  const { detached, compactHost, dock, detach } = windowState;
  return (
    <>
      <button type="button" onClick={detached ? dock : detach}>
        {detached ? '回停时间线' : '拆出时间线'}
      </button>
      {detached &&
        compactHost &&
        createPortal(
          <div className="compact-timeline" aria-label="紧凑时间线">
            <button type="button" aria-label={playing ? '暂停' : '播放'} onClick={toggle}>
              {playing ? '❚❚' : '▶'}
            </button>
            <output>{time.toFixed(1)} 秒</output>
            <input
              aria-label="紧凑播放头"
              type="range"
              min="0"
              max={duration}
              step="0.01"
              value={time}
              onChange={(e) => seek(Number(e.currentTarget.value))}
            />
            <button type="button" onClick={dock}>
              回停时间线
            </button>
          </div>,
          compactHost,
        )}
    </>
  );
}
