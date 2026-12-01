import { useSyncExternalStore } from 'react';
import { displayKey, getBindings, getShortcutSnapshot, subscribeShortcuts } from './shortcuts';

function activeKeys(id: string) {
  return getBindings(id).filter((key): key is string => !!key);
}
function keys(id: string) {
  return activeKeys(id).map(displayKey).join(' / ');
}
function button(id: string, label: string) {
  const bindings = activeKeys(id);
  const aria = bindings.map((key) => key.replace('Ctrl+', 'Control+')).join(' ');
  return {
    title: bindings.length ? label + ' (' + bindings.map(displayKey).join(' / ') + ')' : label,
    'aria-keyshortcuts': aria || undefined,
  };
}
const hints = { keys, button };
export function useShortcutHints() {
  useSyncExternalStore(subscribeShortcuts, getShortcutSnapshot, getShortcutSnapshot);
  return hints;
}
