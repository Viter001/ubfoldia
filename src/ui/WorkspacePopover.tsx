import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Non-modal command popover, portalled so narrow panel headers cannot clip it. */
export function WorkspacePopover({
  label,
  trigger,
  children,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  function close() {
    const trigger = button.current;
    const group = trigger?.closest('[data-side]');
    setOpen(false);
    trigger?.focus();
    requestAnimationFrame(() => {
      if (trigger && !trigger.isConnected)
        group
          ?.querySelector<HTMLButtonElement>('.workspace-restore, .workspace-menu-trigger')
          ?.focus();
    });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = button.current!.getBoundingClientRect();
      const box = popup.current!.getBoundingClientRect();
      setPosition({
        left: Math.max(8, Math.min(anchor.right - box.width, innerWidth - box.width - 8)),
        top: Math.max(8, Math.min(anchor.bottom + 6, innerHeight - box.height - 8)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(popup.current!);
    popup.current?.querySelector<HTMLElement>('button:not(:disabled), input')?.focus();
    return () => observer.disconnect();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        !popup.current?.contains(event.target as Node) &&
        !button.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const resize = () => setOpen(false);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', resize);
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        ref={button}
        className="workspace-menu-trigger"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        title={label}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div
            ref={popup}
            id={id}
            className="workspace-command-menu"
            role="dialog"
            aria-label={label}
            style={position}
            onBlur={(event) => {
              if (
                event.relatedTarget &&
                !event.currentTarget.contains(event.relatedTarget as Node) &&
                event.relatedTarget !== button.current
              )
                setOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
              if (event.target instanceof HTMLInputElement) return;
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              const items = [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
              ];
              if (!items.length) return;
              event.preventDefault();
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? items.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
              items[next].focus();
            }}
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </>
  );
}
