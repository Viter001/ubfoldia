import { useRef, useState } from 'react';
import {
  closePanel,
  collectPanels,
  createGridCross,
  createLocalCross,
  findPanel,
  makePanel,
  nextLabId,
  resizeGrid,
  resizePair,
  splitPanel,
  type LabAxis,
  type LabGrid,
  type LabNode,
  type LabPanel,
  type LabSplitDirection,
} from './panel-lab';

const TONES = ['#3fbf8b', '#d8d24a', '#69a7ff', '#d99aff', '#ef9f6d'];
const SPLIT_LABELS: Array<{ direction: LabSplitDirection; label: string; glyph: string }> = [
  { direction: 'left', label: '向左拆分', glyph: '←' },
  { direction: 'up', label: '向上拆分', glyph: '↑' },
  { direction: 'down', label: '向下拆分', glyph: '↓' },
  { direction: 'right', label: '向右拆分', glyph: '→' },
];

function PanelBody({
  panel,
  onSplit,
  onClose,
}: {
  panel: LabPanel;
  onSplit: (direction: LabSplitDirection) => void;
  onClose: () => void;
}) {
  return (
    <article
      className="lab-panel"
      data-lab-panel={panel.id}
      style={{ '--lab-tone': TONES[panel.tone % TONES.length] } as React.CSSProperties}
    >
      <header className="lab-panel-head">
        <span className="lab-panel-dot" aria-hidden="true" />
        <strong>{panel.title}</strong>
        <span className="lab-panel-kind">空白占位</span>
        <div className="lab-panel-actions">
          {SPLIT_LABELS.map((item) => (
            <button
              key={item.direction}
              type="button"
              aria-label={`在 ${panel.title} ${item.label}`}
              title={item.label}
              onClick={() => onSplit(item.direction)}
            >
              {item.glyph}
            </button>
          ))}
          <button
            type="button"
            className="lab-panel-close"
            aria-label={`关闭 ${panel.title}`}
            title="关闭面板"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </header>
      <div className="lab-panel-body">
        <span>空白占位面板</span>
        <small>在这里测试拆分、移动分隔线和加入新面板</small>
      </div>
    </article>
  );
}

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
        const rect = event.currentTarget.parentElement?.getBoundingClientRect();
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

function LocalTree({
  node,
  onSplit,
  onClose,
  onResize,
}: {
  node: LabNode;
  onSplit: (panelId: string, direction: LabSplitDirection) => void;
  onClose: (panelId: string) => void;
  onResize: (splitId: string, index: number, delta: number) => void;
}) {
  if (node.type === 'panel')
    return (
      <PanelBody
        panel={node}
        onSplit={(direction) => onSplit(node.id, direction)}
        onClose={() => onClose(node.id)}
      />
    );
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
          <LocalTree node={child.node} onSplit={onSplit} onClose={onClose} onResize={onResize} />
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

function SharedGrid({
  grid,
  onResize,
}: {
  grid: LabGrid;
  onResize: (boundary: 'row' | 'column', delta: number) => void;
}) {
  const horizontalDrag = useRef<{ last: number; size: number } | null>(null);
  const verticalDrag = useRef<{ last: number; size: number } | null>(null);
  const handleDrag = (
    boundary: 'row' | 'column',
    event: React.PointerEvent<HTMLDivElement>,
    state: typeof horizontalDrag,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = event.currentTarget.parentElement?.getBoundingClientRect();
    state.current = {
      last: boundary === 'row' ? event.clientY : event.clientX,
      size: Math.max(1, boundary === 'row' ? (rect?.height ?? 1) : (rect?.width ?? 1)),
    };
  };
  const handleMove = (
    boundary: 'row' | 'column',
    event: React.PointerEvent<HTMLDivElement>,
    state: typeof horizontalDrag,
  ) => {
    const current = state.current;
    if (!current) return;
    const position = boundary === 'row' ? event.clientY : event.clientX;
    if (position === current.last) return;
    const delta = ((position - current.last) / current.size) * 100;
    current.last = position;
    onResize(boundary, delta);
  };
  const panels = {
    a4: makePanel('a4', 'A4 左上', 1),
    a1: makePanel('a1', 'A1 右上', 3),
    a3: makePanel('a3', 'A3 左下', 2),
    a2: makePanel('a2', 'A2 右下', 4),
  } as const;
  const cell = (panel: LabPanel) => (
    <div
      className="lab-panel lab-panel-static"
      data-lab-panel={panel.id}
      style={{ '--lab-tone': TONES[panel.tone % TONES.length] } as React.CSSProperties}
    >
      <header className="lab-panel-head">
        <span className="lab-panel-dot" aria-hidden="true" />
        <strong>{panel.title}</strong>
        <span className="lab-panel-kind">共享网格</span>
      </header>
      <div className="lab-panel-body">
        <span>空白占位面板</span>
        <small>横栏联动左右，竖栏联动上下</small>
      </div>
    </div>
  );
  return (
    <div
      className="lab-grid"
      data-testid="lab-shared-grid"
      style={{
        gridTemplateColumns: `${grid.columns[0]}fr 8px ${grid.columns[1]}fr`,
        gridTemplateRows: `${grid.rows[0]}fr 8px ${grid.rows[1]}fr`,
      }}
    >
      <div className="lab-grid-cell" style={{ gridColumn: 1, gridRow: 1 }}>
        {cell(panels.a4)}
      </div>
      <div className="lab-grid-cell" style={{ gridColumn: 3, gridRow: 1 }}>
        {cell(panels.a1)}
      </div>
      <div className="lab-grid-cell" style={{ gridColumn: 1, gridRow: 3 }}>
        {cell(panels.a3)}
      </div>
      <div className="lab-grid-cell" style={{ gridColumn: 3, gridRow: 3 }}>
        {cell(panels.a2)}
      </div>
      <div
        className="lab-grid-divider lab-grid-divider-row"
        role="separator"
        tabIndex={0}
        aria-label="共享横栏"
        aria-orientation="horizontal"
        data-testid="lab-grid-row-divider"
        style={{ gridColumn: '1 / 4', gridRow: 2 }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          onResize(
            'row',
            event.key === 'ArrowDown' ? (event.shiftKey ? 5 : 2) : event.shiftKey ? -5 : -2,
          );
        }}
        onPointerDown={(event) => handleDrag('row', event, horizontalDrag)}
        onPointerMove={(event) => handleMove('row', event, horizontalDrag)}
        onPointerUp={() => (horizontalDrag.current = null)}
        onPointerCancel={() => (horizontalDrag.current = null)}
        onLostPointerCapture={() => (horizontalDrag.current = null)}
      />
      <div
        className="lab-grid-divider lab-grid-divider-column"
        role="separator"
        tabIndex={0}
        aria-label="共享竖栏"
        aria-orientation="vertical"
        data-testid="lab-grid-column-divider"
        style={{ gridColumn: 2, gridRow: '1 / 4' }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          onResize(
            'column',
            event.key === 'ArrowRight' ? (event.shiftKey ? 5 : 2) : event.shiftKey ? -5 : -2,
          );
        }}
        onPointerDown={(event) => handleDrag('column', event, verticalDrag)}
        onPointerMove={(event) => handleMove('column', event, verticalDrag)}
        onPointerUp={() => (verticalDrag.current = null)}
        onPointerCancel={() => (verticalDrag.current = null)}
        onLostPointerCapture={() => (verticalDrag.current = null)}
      />
    </div>
  );
}

export function PanelLab({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'local' | 'shared'>('local');
  const [root, setRoot] = useState<LabNode>(() => createLocalCross());
  const [grid, setGrid] = useState<LabGrid>(() => createGridCross());
  const [notice, setNotice] = useState(
    '点击面板标题上的箭头，在该区域任意方向拆分；拖动分隔线改变比例。',
  );
  const panels = collectPanels(root);

  function addPanel(panelId: string, direction: LabSplitDirection) {
    const target = findPanel(root, panelId);
    if (!target) return;
    const panel = makePanel(nextLabId('panel'), `P${panels.length + 1}`, panels.length);
    setRoot((current) => splitPanel(current, panelId, direction, panel, nextLabId('split')));
    setNotice(
      `已在 ${target.title} 的${direction === 'left' ? '左' : direction === 'right' ? '右' : direction === 'up' ? '上' : '下'}侧加入 ${panel.title}。`,
    );
  }
  function removePanel(panelId: string) {
    const target = findPanel(root, panelId);
    setRoot((current) => {
      const next = closePanel(current, panelId);
      if (next) return next;
      return makePanel(nextLabId('panel'), 'P1', 0);
    });
    setNotice(target ? `已关闭 ${target.title}；空出的空间归还同级区域。` : '已关闭面板。');
  }
  function resetLocal() {
    setRoot(createLocalCross());
    setNotice('已恢复默认 H 型：竖栏共享，左右列横栏独立，A2／A3 不联动。');
  }
  function resetShared() {
    setGrid(createGridCross());
    setNotice('已恢复十字变种：横栏与竖栏在交点共享，仅用于对照。');
  }
  return (
    <section className="panel-lab" data-testid="panel-lab">
      <header className="panel-lab-topbar">
        <div>
          <span className="eyebrow">PANEL FRAMEWORK LAB</span>
          <strong>空白占位面板</strong>
          <small>{panels.length} 个局部面板</small>
        </div>
        <div className="panel-lab-actions">
          <button
            type="button"
            aria-pressed={mode === 'local'}
            data-testid="lab-mode-h"
            onClick={() => {
              setMode('local');
              setNotice('H 型默认：竖栏贯穿，横栏只在所属列内生效；A2／A3 不联动。');
            }}
          >
            H 型框架（默认）
          </button>
          <button
            type="button"
            aria-pressed={mode === 'shared'}
            data-testid="lab-mode-cross"
            onClick={() => {
              setMode('shared');
              setNotice('十字变种：横栏同时改变左右两列，竖栏同时改变上下两行；仅作对照。');
            }}
          >
            十字变种（共享）
          </button>
          <button type="button" onClick={mode === 'local' ? resetLocal : resetShared}>
            重置当前
          </button>
          <button type="button" className="primary" onClick={onClose}>
            返回应用
          </button>
        </div>
      </header>
      <div className="panel-lab-note" role="status">
        <span className="tag">实验说明</span>
        <span>{notice}</span>
      </div>
      <div className="panel-lab-canvas">
        {mode === 'local' ? (
          <LocalTree
            node={root}
            onSplit={addPanel}
            onClose={removePanel}
            onResize={(splitId, index, delta) =>
              setRoot((current) => resizePair(current, splitId, index, delta))
            }
          />
        ) : (
          <SharedGrid
            grid={grid}
            onResize={(boundary, delta) =>
              setGrid((current) => resizeGrid(current, boundary, delta))
            }
          />
        )}
      </div>
      <footer className="panel-lab-footer">
        <span>H 型默认：竖栏贯穿，左右列横栏独立，A2／A3 不联动。</span>
        <span>十字变种：2×2 共享横竖栏，仅作规则对照。</span>
        <span>键盘：分隔线聚焦后用方向键微调，Shift 加速。</span>
      </footer>
    </section>
  );
}
