import { createContext, useContext } from 'react';

export const TimelineWindowContext = createContext<{
  detached: boolean;
  popupDocument: Document | null;
  detach: () => void;
  dock: () => void;
} | null>(null);

/** Dock button shown inside the detached timeline child window. */
export function TimelineWindowControls() {
  const windowState = useContext(TimelineWindowContext);
  if (!windowState || !windowState.detached) return null;
  return (
    <button type="button" onClick={windowState.dock}>
      回停时间线
    </button>
  );
}
