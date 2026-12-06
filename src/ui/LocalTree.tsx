import { useRef, useState } from 'react';
import {
  MAX_FIXED_PX,
  MIN_FIXED_PX,
  SPLIT_DIVIDER_PX,
  fixedPxOf,
  splitChildStyle,
  type LabAxis,
  type LabNode,
  type LabPanel,
  type LabResizeOptions,
} from './panel-lab';

function SplitDivider({
  axis,
  splitId,
  index,
  value,
  min,
  max,
  fixed,
  onResize,
}: {
  axis: LabAxis;
  splitId: string;
  index: number;
  value: number;
  min: number;
  max: number;
  /** True when either neighbour keeps a pixel width instead of a share. */
  fixed: boolean;
  onResize: (splitId: string, index: number, delta: number, options?: LabResizeOptions) => void;
}) {
  const drag = useRef<{ last: number; span: number } | null>(null);
  const [active, setActive] = useState(false);

  /** The split's own extent along the axis; pointer and keyboard both measure it. */
  function spanOf(element: HTMLElement): number {
    const rect = element.closest('.lab-split')?.getBoundingClientRect();
    return Math.max(1, (axis === 'x' ? rect?.width : rect?.height) ?? 1);
  }

  function stop() {
    drag.current = null;
    setActive(false);
  }

  return (
    <div
      className={`lab-divider lab-divider-${axis}${active ? ' lab-divider-active' : ''}`}
      role="separator"
      tabIndex={0}
      aria-label={`调整 ${splitId} 第 ${index + 1} 个分隔线`}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={fixed ? `${Math.round(value)} 像素` : `${Math.round(value)}%`}
      data-testid="lab-divider"
      data-split-id={splitId}
      data-dragging={active ? 'true' : undefined}
      onKeyDown={(event) => {
        const grow =
          (axis === 'x' && event.key === 'ArrowRight') ||
          (axis === 'y' && event.key === 'ArrowDown');
        const shrink =
          (axis === 'x' && event.key === 'ArrowLeft') || (axis === 'y' && event.key === 'ArrowUp');
        if (!grow && !shrink) return;
        event.preventDefault();
        const spanPx = spanOf(event.currentTarget);
        const stepPx = event.shiftKey ? 10 : 2;
        const step = event.shiftKey ? 5 : 2;
        const options: LabResizeOptions = fixed ? { unit: 'px', spanPx } : { spanPx };
        onResize(splitId, index, (grow ? 1 : -1) * (fixed ? stepPx : step), options);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        setActive(true);
        drag.current = {
          last: axis === 'x' ? event.clientX : event.clientY,
          span: spanOf(event.currentTarget),
        };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current) return;
        const position = axis === 'x' ? event.clientX : event.clientY;
        if (position === current.last) return;
        const moved = position - current.last;
        current.last = position;
        // Pointer movement is measured in CSS pixels; the model turns it into a share again.
        onResize(splitId, index, moved, { unit: 'px', spanPx: current.span });
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    />
  );
}

export function LocalTree({
  renderLeaf,
  node,
  onResize,
}: {
  node: LabNode;
  renderLeaf: (panel: LabPanel) => React.ReactNode;
  onResize: (splitId: string, index: number, delta: number, options?: LabResizeOptions) => void;
}) {
  if (node.type === 'panel') return renderLeaf(node);
  return (
    <div
      className={`lab-split lab-split-${node.axis}`}
      data-testid="lab-split"
      data-split-id={node.id}
    >
      {node.children.map((child, index) => {
        const next = node.children[index + 1];
        const fixedPx = fixedPxOf(child);
        const separatorFixedPx = fixedPx ?? (next && fixedPxOf(next));
        const baseStyle = splitChildStyle(child, next ? SPLIT_DIVIDER_PX : 0);
        const childStyle =
          fixedPx !== undefined
            ? {
                ...baseStyle,
                ...(node.axis === 'x'
                  ? { maxWidth: 'calc(100% - 48px)', minWidth: 0 }
                  : { maxHeight: 'calc(100% - 48px)', minHeight: 0 }),
              }
            : baseStyle;
        return (
          <div
            key={child.id}
            className="lab-split-child"
            data-fixed-px={fixedPx}
            style={childStyle}
          >
            <LocalTree renderLeaf={renderLeaf} node={child.node} onResize={onResize} />
            {next && (
              <SplitDivider
                axis={node.axis}
                splitId={node.id}
                index={index}
                value={separatorFixedPx ?? child.size}
                min={separatorFixedPx === undefined ? 8 : MIN_FIXED_PX}
                max={separatorFixedPx === undefined ? 92 : MAX_FIXED_PX}
                fixed={separatorFixedPx !== undefined}
                onResize={onResize}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
