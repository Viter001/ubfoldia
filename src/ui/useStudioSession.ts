import { useCallback, useEffect, useState } from 'react';
import type { State, StudioAction, StudioPayload, StudioValue } from './api';
import { createFocusRefresh } from './focus-refresh';

const emptyState: State = {
  project: null,
  root: '',
  dirty: false,
  canUndo: false,
  canRedo: false,
  missing: [],
  approvedRoots: [],
};

/** One-shot recent-project warning carried by a state-like response. */
function recentWarning(value: unknown): string {
  if (!value || typeof value !== 'object' || !('recentWarning' in value)) return '';
  const warning = (value as { recentWarning?: unknown }).recentWarning;
  return typeof warning === 'string' ? warning : '';
}

/**
 * Owns the renderer's project snapshot, the typed bridge requests and the
 * banner message. It does not own selection or workspace state.
 *
 * Full states enter React only through `window.studio.subscribe`; an invoke
 * response is the command's return value, and the preload bridge hands the
 * same snapshot to the subscription once (it never applies a second time).
 */
export function useStudioSession() {
  const [state, setState] = useState<State>(emptyState);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const invoke = useCallback(
    async <A extends StudioAction>(
      action: A,
      ...args: undefined extends StudioPayload<A>
        ? [payload?: StudioPayload<A>]
        : [payload: StudioPayload<A>]
    ): Promise<StudioValue<A> | null> => {
      setError('');
      try {
        const response = await window.studio.invoke(action, ...args);
        if (!response.ok) throw Error(response.error);
        const value = response.value;
        const warning = recentWarning(value);
        if (warning) setMessage(warning);
        return value ?? null;
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
        return null;
      }
    },
    [],
  );

  useEffect(() => {
    const off = window.studio.subscribe(setState);
    // Focus can fire in bursts; one bounded full refresh rechecks every asset
    // (including ones skipped by an earlier refresh) without piling up IPC.
    const focus = createFocusRefresh({ run: () => void invoke('state') });
    const refresh = () => focus();
    window.addEventListener('focus', refresh);
    void invoke('state');
    return () => {
      window.removeEventListener('focus', refresh);
      focus.cancel();
      off();
    };
  }, [invoke]);

  const clearBanner = useCallback(() => {
    setError('');
    setMessage('');
  }, []);

  return { state, setState, error, message, setError, setMessage, clearBanner, invoke };
}
