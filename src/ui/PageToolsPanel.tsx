import { createPortal } from 'react-dom';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import type { PageTool } from './page-tools';
import type { PageTextWritingMode } from '../core/text-style';
import { useShortcutHints } from './useShortcutHints';

/** Container widths below this stay a single vertical icon column. */
const SINGLE_COLUMN_MAX = 72;
/** Two compact PR-style columns up to this measured content width. */
const TWO_COLUMN_MAX = 130;
/** Short panes switch to one horizontal icon row. */
const ROW_HEIGHT_MAX = 72;

export type PageToolsLayout = 'column' | 'grid' | 'flow' | 'row';

/**
 * Pick the compact tool layout from the measured content box (not the panel
 * shell). Kept pure so the responsive contract is unit-testable without DOM.
 */
export function toolsLayoutFor(width?: number, height?: number): PageToolsLayout {
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return 'column';
  if (
    typeof height === 'number' &&
    Number.isFinite(height) &&
    height > 0 &&
    height < ROW_HEIGHT_MAX &&
    width > height
  )
    return 'row';
  if (width < SINGLE_COLUMN_MAX) return 'column';
  if (width <= TWO_COLUMN_MAX) return 'grid';
  return 'flow';
}

type SubTool = {
  /** Stable data-testid suffix promised to the desktop acceptance script. */
  testId: string;
  label: string;
  /** Null marks a stage-3 placeholder that must stay visible but inert. */
  tool: PageTool | null;
  actionId?: string;
  disabled?: boolean;
  stage?: string;
  /** T corner menu: which writing mode this radio activates. */
  orientation?: PageTextWritingMode;
};

type ToolGroup = {
  testId: string;
  label: string;
  tool: PageTool;
  actionId: string;
  icon: ReactNode;
  disabled?: boolean;
  stage?: string;
  children?: SubTool[];
};

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function ToolIcon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

const GROUPS: readonly ToolGroup[] = [
  {
    testId: 'page-tool-select',
    label: '选择工具',
    tool: 'select',
    actionId: 'page.tool.select',
    icon: (
      <ToolIcon>
        <path {...stroke} d="M4.5 2.8l10.2 6.3-4.6 1.1-2.1 4.4z" />
        <path {...stroke} d="M10.2 10.3l3.5 4.4" />
      </ToolIcon>
    ),
  },
  {
    testId: 'page-tool-track-select',
    label: '向前选择轨道',
    tool: 'track-select',
    actionId: 'page.tool.track-select',
    icon: (
      <ToolIcon>
        <path {...stroke} d="M3.5 4.5h13M3.5 8.5h13M3.5 12.5h9" />
        <path {...stroke} d="M13 15.5l3-2.2-3-2.2" />
      </ToolIcon>
    ),
    children: [
      {
        testId: 'page-tool-track-select-all',
        label: '向前选择轨道',
        tool: 'track-select',
        actionId: 'page.tool.track-select',
      },
      {
        testId: 'page-tool-track-select-current',
        label: '仅当前轨',
        tool: 'track-select-current',
        actionId: 'page.tool.track-select-current',
      },
    ],
  },
  {
    testId: 'page-tool-razor',
    label: '剃刀工具',
    tool: 'razor',
    actionId: 'page.tool.razor',
    icon: (
      <ToolIcon>
        <path {...stroke} d="M4 16l2.2-5.3 7.2-7.2 2.1 2.1-7.2 7.2z" />
        <path {...stroke} d="M12.7 4.7l2.6 2.6" />
      </ToolIcon>
    ),
  },
  {
    testId: 'page-tool-slip',
    label: '外滑工具',
    tool: 'slip',
    actionId: 'page.tool.slip',
    icon: (
      <ToolIcon>
        <path {...stroke} d="M3 10h14M6.5 6.5L3 10l3.5 3.5M13.5 6.5L17 10l-3.5 3.5" />
      </ToolIcon>
    ),
  },
  {
    testId: 'page-tool-pen',
    label: '钢笔轨道',
    tool: 'pen',
    actionId: 'page.tool.pen',
    icon: (
      <ToolIcon>
        <path {...stroke} d="M10 2.8l5.2 5.2-3.8 8-3.8-8z" />
        <circle {...stroke} cx="10" cy="9.5" r="1.4" />
      </ToolIcon>
    ),
    children: [
      {
        testId: 'page-tool-pen-draw',
        label: '钢笔轨道',
        tool: 'pen',
        actionId: 'page.tool.pen',
      },
      {
        testId: 'page-tool-pen-convert',
        label: '转换路径点',
        tool: 'pen-convert',
      },
    ],
  },
  {
    testId: 'page-tool-path-shape',
    label: '形状轨道',
    tool: 'path-shape',
    actionId: 'page.tool.path-shape',
    icon: (
      <ToolIcon>
        <ellipse {...stroke} cx="10" cy="10" rx="6.5" ry="4.5" strokeDasharray="2.5 2" />
        <rect x="2.2" y="8.6" width="2.8" height="2.8" rx="0.5" fill="currentColor" />
        <rect x="15" y="8.6" width="2.8" height="2.8" rx="0.5" fill="currentColor" />
        <rect x="8.6" y="4.1" width="2.8" height="2.8" rx="0.5" fill="currentColor" />
      </ToolIcon>
    ),
    children: [
      {
        testId: 'page-tool-path-shape-ellipse',
        label: '椭圆环绕轨道',
        tool: 'path-shape',
      },
      {
        testId: 'page-tool-path-shape-rectangle',
        label: '矩形巡游轨道',
        tool: 'path-rectangle',
      },
      {
        testId: 'page-tool-path-shape-arc',
        label: '弧线摆动轨道',
        tool: 'path-arc',
      },
    ],
  },
  {
    testId: 'page-tool-crop',
    label: '裁剪工具',
    tool: 'crop',
    actionId: 'page.tool.crop',
    icon: (
      <ToolIcon>
        <path {...stroke} d="M5.5 2.5v10h10M2.5 5.5h10v10" />
      </ToolIcon>
    ),
    children: [
      {
        testId: 'page-tool-crop-primary',
        label: '裁剪工具',
        tool: 'crop',
        actionId: 'page.tool.crop',
      },
      {
        testId: 'page-tool-pivot',
        label: '轴点编辑',
        tool: 'pivot',
        actionId: 'canvas.pivot',
      },
    ],
  },
  {
    testId: 'page-tool-hand',
    label: '抓手平移',
    tool: 'hand',
    actionId: 'canvas.hand',
    icon: (
      <ToolIcon>
        <path
          {...stroke}
          d="M7.2 9V4.6a1.2 1.2 0 0 1 2.4 0v3.6M9.6 8V3.4a1.2 1.2 0 0 1 2.4 0V9M12 8.6V5.2a1.2 1.2 0 0 1 2.4 0v5.4a5 5 0 0 1-5 5h-.7a4.2 4.2 0 0 1-3.2-1.6l-2.3-3.2a1.1 1.1 0 0 1 1.7-1.4L7.2 11"
        />
      </ToolIcon>
    ),
    children: [
      {
        testId: 'page-tool-hand-primary',
        label: '抓手平移',
        tool: 'hand',
        actionId: 'canvas.hand',
      },
      {
        testId: 'page-tool-zoom',
        label: '缩放工具',
        tool: 'zoom',
        actionId: 'page.tool.zoom',
      },
    ],
  },
  {
    testId: 'page-tool-text',
    label: '文字工具',
    tool: 'text',
    actionId: 'page.tool.text',
    icon: (
      <ToolIcon>
        <path {...stroke} d="M4 5V3.5h12V5M10 3.5v13M7.5 16.5h5" />
      </ToolIcon>
    ),
    children: [
      {
        testId: 'page-tool-text-horizontal',
        label: '横排文字',
        tool: 'text',
        actionId: 'page.tool.text',
        orientation: 'horizontal',
      },
      {
        testId: 'page-tool-text-vertical',
        label: '竖排文字',
        tool: 'text',
        actionId: 'page.tool.text',
        orientation: 'vertical',
      },
    ],
  },
];

function ShortcutKeys({ actionId, disabled }: { actionId?: string; disabled?: boolean }) {
  const hints = useShortcutHints();
  if (disabled || !actionId) return null;
  const keys = hints.keys(actionId);
  return keys ? <kbd>{keys}</kbd> : null;
}

export function PageToolsPanel({
  activeTool,
  onToolChange,
  textOrientation = 'horizontal',
  onTextOrientationChange,
}: {
  activeTool: PageTool;
  onToolChange: (tool: PageTool) => void;
  /** Session T variant from PageWorkspace; optional for direct mounts. */
  textOrientation?: PageTextWritingMode;
  onTextOrientationChange?: (orientation: PageTextWritingMode) => void;
}) {
  const hints = useShortcutHints();
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClickRef = useRef<string | null>(null);
  const [box, setBox] = useState({ width: 44, height: 240 });
  const [menu, setMenu] = useState<{
    group: ToolGroup;
    trigger: HTMLButtonElement;
    left: number;
    top: number;
  } | null>(null);

  useEffect(
    () => () => {
      if (longPressRef.current) clearTimeout(longPressRef.current);
    },
    [],
  );

  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const measure = (entry?: ResizeObserverEntry) => {
      // Read border-box dimensions instead of contentRect so layout-driven
      // padding/scrollbar changes never feed back into an oscillation loop.
      const border = entry?.borderBoxSize?.[0];
      const rect = border ? null : element.getBoundingClientRect();
      const width = border ? border.inlineSize : (rect?.width ?? 0);
      const height = border ? border.blockSize : (rect?.height ?? 0);
      if (width > 0 && height > 0) {
        setBox((current) =>
          Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5
            ? current
            : { width, height },
        );
      }
    };
    measure();
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const layout = toolsLayoutFor(box.width, box.height);

  useEffect(() => {
    if (!menu) return;
    const doc = menu.trigger.ownerDocument;
    const win = doc.defaultView;
    const close = () => setMenu(null);
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target)) return;
      if (menu.trigger.contains(target)) return;
      setMenu(null);
    };
    doc.addEventListener('pointerdown', onPointerDown, true);
    win?.addEventListener('resize', close);
    win?.addEventListener('scroll', close, true);
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown, true);
      win?.removeEventListener('resize', close);
      win?.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu) return;
    const menuElement = menuRef.current;
    if (!menuElement) return;
    const win = menu.trigger.ownerDocument.defaultView;
    if (!win) return;
    const rect = menuElement.getBoundingClientRect();
    const triggerRect = menu.trigger.getBoundingClientRect();
    const nextTop =
      rect.bottom > win.innerHeight - 6 ? Math.max(6, win.innerHeight - rect.height - 6) : menu.top;
    let nextLeft = menu.left;
    if (menu.left < triggerRect.left && rect.right > triggerRect.left - 6) {
      nextLeft = Math.max(6, triggerRect.left - rect.width - 6);
    } else if (rect.right > win.innerWidth - 6) {
      const flipped = triggerRect.left - rect.width - 6;
      nextLeft = flipped >= 6 ? flipped : Math.max(6, win.innerWidth - rect.width - 6);
    } else {
      nextLeft = Math.max(6, Math.min(menu.left, win.innerWidth - rect.width - 6));
    }
    if (nextTop !== menu.top || nextLeft !== menu.left) {
      setMenu((current) =>
        current && current.group === menu.group
          ? { ...current, top: nextTop, left: nextLeft }
          : current,
      );
      return;
    }
    const first = menuElement.querySelector<HTMLButtonElement>(
      '[role="menuitemradio"]:not(:disabled)',
    );
    (first ?? menuElement).focus({ preventScroll: true });
  }, [menu]);

  function closeMenu(restoreFocus = false) {
    const trigger = menu?.trigger;
    suppressClickRef.current = null;
    setMenu(null);
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }

  function openMenu(group: ToolGroup, trigger: HTMLButtonElement) {
    if (!group.children?.length) return;
    const win = trigger.ownerDocument.defaultView;
    if (!win) return;
    const rect = trigger.getBoundingClientRect();
    const width = 216;
    const estimatedHeight = 12 + group.children.length * 36;
    let left = rect.right + 6;
    if (left + width > win.innerWidth - 6) left = Math.max(6, rect.left - width - 6);
    let top = rect.top;
    if (top + estimatedHeight > win.innerHeight - 6)
      top = Math.max(6, win.innerHeight - estimatedHeight - 6);
    setMenu({ group, trigger, left, top });
  }

  function clearLongPress() {
    if (longPressRef.current) clearTimeout(longPressRef.current);
    longPressRef.current = null;
  }

  function choose(tool: PageTool) {
    closeMenu();
    onToolChange(tool);
  }

  function variantMatches(child: SubTool): boolean {
    if (child.tool === null || child.tool !== activeTool) return false;
    if (child.orientation) return child.orientation === textOrientation;
    return true;
  }

  function chooseChild(child: SubTool) {
    if (!child.tool) return;
    if (child.orientation) {
      // T orientation is a session radio, not a separate tool: select the mode,
      // close the menu and return focus to the trigger before activating T.
      onTextOrientationChange?.(child.orientation);
      closeMenu(true);
      onToolChange(child.tool);
      return;
    }
    closeMenu();
    onToolChange(child.tool);
  }

  function groupActive(group: ToolGroup): boolean {
    if (group.tool === activeTool) return true;
    return !!group.children?.some(variantMatches);
  }

  function activeVariant(group: ToolGroup): SubTool | undefined {
    return group.children?.find(variantMatches);
  }

  function menuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    // Keep open sub-tool menu focus from leaking tool/undo shortcuts to native window listeners.
    event.stopPropagation();
    event.nativeEvent.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    )
      return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitemradio"]:not(:disabled)',
      ) ?? [],
    );
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(event.target as HTMLButtonElement);
    let index = 0;
    if (event.key === 'End') index = items.length - 1;
    else if (event.key === 'ArrowDown') index = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === 'ArrowUp')
      index = current <= 0 ? items.length - 1 : (current - 1) % items.length;
    items[index].focus({ preventScroll: true });
  }

  return (
    <div
      ref={rootRef}
      className="page-tools-panel"
      data-testid="page-tools-panel"
      data-active-tool={activeTool}
      data-layout={layout}
    >
      <div
        className="page-tools-grid"
        role="toolbar"
        aria-label="页面工具"
        aria-orientation={layout === 'row' ? 'horizontal' : 'vertical'}
      >
        {GROUPS.map((group) => {
          const pressed = group.disabled ? false : groupActive(group);
          const variant = activeVariant(group);
          const baseHint = hints.button(group.actionId, group.label);
          const children = group.children ?? [];
          const childHints = children
            .filter(
              (child) =>
                !child.disabled &&
                child.actionId &&
                (child.actionId !== group.actionId || Boolean(child.orientation)),
            )
            .map((child) => hints.button(child.actionId as string, child.label).title);
          const stageChild = children.find((child) => child.stage);
          const stageHint = stageChild ? stageChild.label + '：' + stageChild.stage : null;
          const title =
            group.disabled && group.stage
              ? group.label + ' · ' + group.stage
              : [
                  baseHint.title,
                  ...childHints,
                  ...(stageHint ? [stageHint] : []),
                  ...(variant ? ['当前：' + variant.label] : []),
                ].join(' · ');
          const keyList = group.disabled
            ? ''
            : [
                ...new Set(
                  [
                    hints.keys(group.actionId),
                    ...children
                      .filter((child) => !child.disabled && child.actionId)
                      .map((child) => hints.keys(child.actionId as string)),
                  ].filter(Boolean),
                ),
              ].join(' / ');
          return (
            <button
              key={group.testId}
              type="button"
              className="page-tool-btn"
              data-testid={group.testId}
              data-tool-id={group.disabled ? undefined : group.tool}
              data-has-menu={children.length ? 'true' : undefined}
              data-active-variant={variant ? variant.tool : undefined}
              aria-pressed={pressed}
              aria-haspopup={children.length ? 'menu' : undefined}
              aria-expanded={children.length ? menu?.group.testId === group.testId : undefined}
              aria-label={
                group.label +
                (group.disabled && group.stage
                  ? '，' + group.stage
                  : keyList
                    ? '，快捷键 ' + keyList
                    : '')
              }
              aria-keyshortcuts={group.disabled ? undefined : baseHint['aria-keyshortcuts']}
              title={title}
              disabled={group.disabled}
              onClick={(event) => {
                if (event.detail > 0 && suppressClickRef.current === group.testId) {
                  suppressClickRef.current = null;
                  return;
                }
                choose(group.tool);
              }}
              onContextMenu={(event) => {
                if (!children.length) return;
                event.preventDefault();
                event.stopPropagation();
                openMenu(group, event.currentTarget);
              }}
              onPointerDown={(event) => {
                if (event.button !== 0 || !children.length || group.disabled) return;
                suppressClickRef.current = null;
                const trigger = event.currentTarget;
                clearLongPress();
                longPressRef.current = setTimeout(() => {
                  longPressRef.current = null;
                  suppressClickRef.current = group.testId;
                  openMenu(group, trigger);
                }, 450);
              }}
              onPointerUp={clearLongPress}
              onPointerLeave={clearLongPress}
              onPointerCancel={clearLongPress}
              onKeyDown={(event) => {
                if (!children.length) return;
                if (
                  event.key === 'ArrowDown' ||
                  event.key === 'ArrowUp' ||
                  event.key === 'ContextMenu' ||
                  (event.shiftKey && event.key === 'F10')
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  openMenu(group, event.currentTarget);
                }
              }}
            >
              {group.icon}
            </button>
          );
        })}
      </div>
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className="page-tool-menu"
            role="menu"
            aria-label={menu.group.label + '选项'}
            tabIndex={-1}
            style={{ left: menu.left, top: menu.top }}
            onKeyDown={menuKeyDown}
          >
            {menu.group.children?.map((child) => {
              const childHint =
                child.actionId && !child.disabled
                  ? hints.button(child.actionId, child.label)
                  : { title: child.label, 'aria-keyshortcuts': undefined };
              return (
                <button
                  key={child.testId}
                  type="button"
                  role="menuitemradio"
                  data-testid={child.testId}
                  aria-checked={variantMatches(child)}
                  aria-label={child.label}
                  title={childHint.title}
                  disabled={child.disabled}
                  onClick={() => chooseChild(child)}
                >
                  <span>
                    {child.label}
                    {child.stage ? <small className="page-tool-stage">{child.stage}</small> : null}
                  </span>
                  <ShortcutKeys actionId={child.actionId} disabled={child.disabled} />
                </button>
              );
            })}
          </div>,
          menu.trigger.ownerDocument.body,
        )}
    </div>
  );
}
