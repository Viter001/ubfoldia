import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

const layoutKey = 'ubfoldia.timeline.detached.v1';
function remember(detached: boolean) {
  try {
    if (detached) localStorage.setItem(layoutKey, '1');
    else localStorage.removeItem(layoutKey);
  } catch {
    /* The current session still works without local preferences. */
  }
}

/** Move the same React portal between its normal slot and a same-origin child window. */
export function useTimelineWindow() {
  const [host] = useState(() =>
    typeof document === 'undefined' ? null : document.createElement('div'),
  );
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [popup, setPopup] = useState<Window | null>(null);
  const detach = useCallback(() => {
    if (popup && !popup.closed) {
      popup.focus();
      return;
    }
    const child = window.open(
      'about:blank',
      'ubfoldia-page-timeline',
      'popup,width=1000,height=440',
    );
    if (!child) return;
    remember(true);
    setPopup(child);
  }, [popup]);
  const dock = useCallback(() => {
    remember(false);
    setPopup(null);
    if (popup && !popup.closed) popup.close();
  }, [popup]);
  useLayoutEffect(() => {
    if (!host) return;
    host.className = 'timeline-module-host';
    if (!popup || popup.closed) return;
    const doc = popup.document;
    doc.title = '页内时间线 · 未视之视';
    doc.body.className = 'detached-timeline-window';
    const base = doc.createElement('base');
    base.href = document.baseURI;
    doc.head.appendChild(base);
    document
      .querySelectorAll('link[rel=stylesheet], style')
      .forEach((el) => doc.head.appendChild(el.cloneNode(true)));
    const copyTheme = () => {
      doc.documentElement.className = document.documentElement.className;
      doc.documentElement.dataset.theme = document.documentElement.dataset.theme ?? '';
    };
    copyTheme();
    const observer = new MutationObserver(copyTheme);
    observer.observe(document.documentElement, { attributes: true });
    doc.body.appendChild(host);
    const onClose = () => {
      remember(false);
      setPopup(null);
    };
    popup.addEventListener('pagehide', onClose);
    return () => {
      observer.disconnect();
      popup.removeEventListener('pagehide', onClose);
      if (host.ownerDocument !== document) document.adoptNode(host);
    };
  }, [host, popup]);
  useLayoutEffect(() => {
    if (popup || !host || !slot) return;
    slot.appendChild(host);
    // The center-bottom leaf reuses its DOM wrapper for module tabs, so the portal host
    // has to leave the slot when the timeline tab is replaced; otherwise the timeline
    // stays layered over the module that now owns that element.
    return () => {
      if (host.parentNode === slot) slot.removeChild(host);
    };
  }, [host, popup, slot]);
  useEffect(() => {
    let detached = false;
    try {
      detached = localStorage.getItem(layoutKey) === '1';
    } catch {
      return;
    }
    if (!detached) return;
    // Deferring lets StrictMode cancel the first mount before opening a window.
    const id = window.setTimeout(detach, 0);
    return () => window.clearTimeout(id);
  }, []);
  useEffect(
    () => () => {
      if (popup && !popup.closed) popup.close();
    },
    [popup],
  );
  const popupDocument = popup && !popup.closed ? popup.document : null;
  return { host, setSlot, detached: !!popup, popupDocument, detach, dock };
}
