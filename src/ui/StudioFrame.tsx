import {
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { WorkspaceController } from './useWorkspaceLayout';

const MIN_LEFT = 180;
const MAX_LEFT = 480;
const MIN_RIGHT = 240;
const MAX_RIGHT = 520;
const TOOLS_WIDTH = 44;

type Drag = { side: 'left' | 'right'; startX: number; startWidth: number; width: number };

const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, value)));

/**
 * 「素材处理」三栏外壳：持久化左/右栏宽与折叠，复用页面工作区的拖拽手感。
 * StudioWorkspace 自身的 grid 读取 --studio-left / --studio-right；
 * 折叠时列宽归零并隐藏对应 side，工具条（44px）始终保留。
 */
export function StudioFrame({
  workspace,
  hidden,
  children,
}: {
  workspace: WorkspaceController;
  hidden?: boolean;
  children: ReactNode;
}) {
  const { layout } = workspace;
  const [drag, setDrag] = useState<Drag | null>(null);
  const width = (side: 'left' | 'right') =>
    drag?.side === side ? drag.width : side === 'left' ? layout.leftWidth : layout.rightWidth;
  const left = width('left');
  const right = width('right');
  const leftCollapsed = layout.leftCollapsed;
  const rightCollapsed = layout.rightCollapsed;

  // Window-level listeners keep the drag alive even when the moving divider
  // slides away from the pointer; pointer capture alone proved unreliable once
  // the element re-renders under a synthetic pointer stream.
  function start(side: 'left' | 'right', event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if ((side === 'left' && leftCollapsed) || (side === 'right' && rightCollapsed)) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width(side);
    let latest = startWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientX - startX;
      latest =
        side === 'left'
          ? clamp(startWidth + delta, MIN_LEFT, MAX_LEFT)
          : clamp(startWidth - delta, MIN_RIGHT, MAX_RIGHT);
      setDrag({ side, startX, startWidth, width: latest });
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setDrag(null);
      workspace.patch(side === 'left' ? { leftWidth: latest } : { rightWidth: latest });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    setDrag({ side, startX, startWidth, width: startWidth });
  }
  const style = {
    '--studio-left': `${leftCollapsed ? 0 : left}px`,
    '--studio-right': `${rightCollapsed ? 0 : right}px`,
  } as CSSProperties;

  return (
    <div
      className={`studio-frame${drag ? ' studio-frame-dragging' : ''}`}
      hidden={hidden}
      data-left-collapsed={leftCollapsed || undefined}
      data-right-collapsed={rightCollapsed || undefined}
      style={style}
    >
      {!leftCollapsed && (
        <div
          className="studio-split"
          data-side="left"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整素材处理左侧栏宽度"
          title="拖动调整左侧栏宽度，双击恢复默认"
          style={{ left: TOOLS_WIDTH + left }}
          onPointerDown={(event) => start('left', event)}
          onDoubleClick={() => workspace.patch({ leftWidth: 210 })}
        />
      )}
      {children}
      {!rightCollapsed && (
        <div
          className="studio-split"
          data-side="right"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整素材处理右侧栏宽度"
          title="拖动调整右侧栏宽度，双击恢复默认"
          style={{ right }}
          onPointerDown={(event) => start('right', event)}
          onDoubleClick={() => workspace.patch({ rightWidth: 265 })}
        />
      )}
    </div>
  );
}
