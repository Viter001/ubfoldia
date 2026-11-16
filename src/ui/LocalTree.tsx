import { useRef } from 'react';
import type { LabAxis, LabNode, LabPanel } from './panel-lab';
function SplitDivider({
  axis,
  splitId,
  index,
  value,
  onResize,
}: {
  axis: LabAxis;
  splitId: string;
  index: number;
  value: number;
  onResize: (splitId: string, index: number, delta: number) => void;
}) {
  const drag = useRef<{ last: number; size: number } | null>(null);
  return (
    <div
      className={`lab-divider lab-divider-${axis}`}
      role="separator"
      tabIndex={0}
      aria-label={`调整 ${splitId} 第 ${index + 1} 个分隔线`}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(value)}
      aria-valuemin={8}
      aria-valuemax={92}
      data-testid="lab-divider"
      data-split-id={splitId}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 5 : 2;
        if (axis === 'x' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault();
          onResize(splitId, index, event.key === 'ArrowRight' ? step : -step);
        }
        if (axis === 'y' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault();
          onResize(splitId, index, event.key === 'ArrowDown' ? step : -step);
        }
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.closest('.lab-split')?.getBoundingClientRect();
        drag.current = {
          last: axis === 'x' ? event.clientX : event.clientY,
          size: Math.max(1, axis === 'x' ? (rect?.width ?? 1) : (rect?.height ?? 1)),
        };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current) return;
        const position = axis === 'x' ? event.clientX : event.clientY;
        if (position === current.last) return;
        const delta = ((position - current.last) / current.size) * 100;
        current.last = position;
        onResize(splitId, index, delta);
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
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
  onResize: (splitId: string, index: number, delta: number) => void;
}) {
  if (node.type === 'panel') return renderLeaf(node);
  return (
    <div
      className={`lab-split lab-split-${node.axis}`}
      data-testid="lab-split"
      data-split-id={node.id}
    >
      {node.children.map((child, index) => (
        <div
          key={child.id}
          className="lab-split-child"
          style={{ flexGrow: child.size, flexBasis: 0 }}
        >
          <LocalTree renderLeaf={renderLeaf} node={child.node} onResize={onResize} />
          {index < node.children.length - 1 && (
            <SplitDivider
              axis={node.axis}
              splitId={node.id}
              index={index}
              value={child.size}
              onResize={onResize}
            />
          )}
        </div>
      ))}
    </div>
  );
}
