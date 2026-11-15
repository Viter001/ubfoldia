import { useRef, useState } from 'react';
import {
  closePanel,
  collectPanels,
  findPanel,
  makePanel,
  nextLabId,
  resizePair,
  splitPanel,
  type LabAxis,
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
        <small>在这里测试区域内部拆分和分隔线调整</small>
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

type HRegionKey = 'left' | 'top' | 'bottom' | 'right';
type HBars = { left: number; right: number; middle: number };
type BarKind = keyof HBars;

const H_REGIONS: Record<HRegionKey, { title: string; tone: number }> = {
  left: { title: '左区', tone: 1 },
  top: { title: '中上区', tone: 3 },
  bottom: { title: '中下区', tone: 2 },
  right: { title: '右区', tone: 4 },
};

function createHRegions(): Record<HRegionKey, LabNode> {
  return {
    left: makePanel('h-left', '左区', H_REGIONS.left.tone),
    top: makePanel('h-top', '中上区', H_REGIONS.top.tone),
    bottom: makePanel('h-bottom', '中下区', H_REGIONS.bottom.tone),
    right: makePanel('h-right', '右区', H_REGIONS.right.tone),
  };
}

const clampBars = (kind: BarKind, bars: HBars, delta: number): HBars => {
  const next = { ...bars };
  if (kind === 'left') next.left = Math.max(8, Math.min(next.right - 8, next.left + delta));
  else if (kind === 'right') next.right = Math.max(next.left + 8, Math.min(92, next.right + delta));
  else next.middle = Math.max(10, Math.min(90, next.middle + delta));
  return next;
};

function HFrame({
  regions,
  bars,
  onBars,
  onSplit,
  onClose,
  onResize,
}: {
  regions: Record<HRegionKey, LabNode>;
  bars: HBars;
  onBars: (bars: HBars) => void;
  onSplit: (region: HRegionKey, panelId: string, direction: LabSplitDirection) => void;
  onClose: (region: HRegionKey, panelId: string) => void;
  onResize: (region: HRegionKey, splitId: string, index: number, delta: number) => void;
}) {
  const drag = useRef<{
    kind: BarKind;
    bars: HBars;
    clientX: number;
    clientY: number;
    width: number;
    height: number;
  } | null>(null);
  const frame = useRef<HTMLDivElement>(null);

  function beginBar(kind: BarKind, event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = frame.current?.getBoundingClientRect();
    drag.current = {
      kind,
      bars: { ...bars },
      clientX: event.clientX,
      clientY: event.clientY,
      width: Math.max(1, rect?.width ?? 1),
      height: Math.max(1, rect?.height ?? 1),
    };
  }

  function moveBar(event: React.PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current) return;
    const dx = ((event.clientX - current.clientX) / current.width) * 100;
    const dy = ((event.clientY - current.clientY) / current.height) * 100;
    onBars(clampBars(current.kind, current.bars, current.kind === 'middle' ? dy : dx));
  }

  function keyBar(kind: BarKind, delta: number) {
    onBars(clampBars(kind, bars, delta));
  }

  const regionStyle = (region: HRegionKey): React.CSSProperties => {
    if (region === 'left') return { left: 0, width: `${bars.left}%`, top: 0, bottom: 0 };
    if (region === 'right')
      return { left: `${bars.right}%`, width: `${100 - bars.right}%`, top: 0, bottom: 0 };
    if (region === 'top')
      return {
        left: `${bars.left}%`,
        width: `${bars.right - bars.left}%`,
        top: 0,
        height: `${bars.middle}%`,
      };
    return {
      left: `${bars.left}%`,
      width: `${bars.right - bars.left}%`,
      top: `${bars.middle}%`,
      height: `${100 - bars.middle}%`,
    };
  };

  function bar(
    kind: BarKind,
    label: string,
    extraStyle: React.CSSProperties,
    orientation: 'vertical' | 'horizontal',
  ) {
    return (
      <div
        className={`lab-h-bar lab-h-bar-${kind}`}
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-orientation={orientation}
        aria-valuenow={Math.round(bars[kind])}
        aria-valuemin={kind === 'middle' ? 10 : 8}
        aria-valuemax={kind === 'middle' ? 90 : 92}
        data-testid={`lab-h-${kind}-bar`}
        style={extraStyle}
        onKeyDown={(event) => {
          const negative =
            (orientation === 'vertical' && event.key === 'ArrowLeft') ||
            (orientation === 'horizontal' && event.key === 'ArrowUp');
          const positive =
            (orientation === 'vertical' && event.key === 'ArrowRight') ||
            (orientation === 'horizontal' && event.key === 'ArrowDown');
          if (!negative && !positive) return;
          event.preventDefault();
          keyBar(kind, (positive ? 1 : -1) * (event.shiftKey ? 5 : 2));
        }}
        onPointerDown={(event) => beginBar(kind, event)}
        onPointerMove={moveBar}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <span>{label}</span>
      </div>
    );
  }

  return (
    <div className="lab-h-frame" ref={frame} data-testid="lab-h-frame">
      {(Object.keys(H_REGIONS) as HRegionKey[]).map((region) => (
        <div
          key={region}
          className={`lab-h-region lab-h-region-${region}`}
          data-testid={`lab-region-${region}`}
          style={regionStyle(region)}
        >
          <LocalTree
            node={regions[region]}
            onSplit={(panelId, direction) => onSplit(region, panelId, direction)}
            onClose={(panelId) => onClose(region, panelId)}
            onResize={(splitId, index, delta) => onResize(region, splitId, index, delta)}
          />
        </div>
      ))}
      {bar('left', '左竖栏', { left: `${bars.left}%` }, 'vertical')}
      {bar('right', '右竖栏', { left: `${bars.right}%` }, 'vertical')}
      {bar(
        'middle',
        '中横栏',
        {
          left: `${bars.left}%`,
          width: `${bars.right - bars.left}%`,
          top: `${bars.middle}%`,
        },
        'horizontal',
      )}
    </div>
  );
}

export function PanelLab({ onClose }: { onClose: () => void }) {
  const [regions, setRegions] = useState<Record<HRegionKey, LabNode>>(() => createHRegions());
  const [bars, setBars] = useState<HBars>({ left: 24, right: 76, middle: 46 });
  const [notice, setNotice] = useState(
    '标准 H 型：左竖栏、右竖栏、中横栏。竖栏改变两侧与中间宽度，中横栏只改变中上／中下高度。',
  );
  const count = (Object.keys(H_REGIONS) as HRegionKey[]).reduce(
    (total, region) => total + collectPanels(regions[region]).length,
    0,
  );

  function addPanel(region: HRegionKey, panelId: string, direction: LabSplitDirection) {
    const target = findPanel(regions[region], panelId);
    if (!target) return;
    const panel = makePanel(
      nextLabId('panel'),
      `${H_REGIONS[region].title} P${collectPanels(regions[region]).length + 1}`,
      count,
    );
    setRegions((current) => ({
      ...current,
      [region]: splitPanel(current[region], panelId, direction, panel, nextLabId('split')),
    }));
    setNotice(`已在${H_REGIONS[region].title}的 ${target.title} 内加入 ${panel.title}。`);
  }

  function removePanel(region: HRegionKey, panelId: string) {
    const target = findPanel(regions[region], panelId);
    setRegions((current) => {
      const next = closePanel(current[region], panelId);
      return {
        ...current,
        [region]:
          next ?? makePanel(nextLabId('panel'), H_REGIONS[region].title, H_REGIONS[region].tone),
      };
    });
    setNotice(target ? `已关闭 ${target.title}；该区域保留为空白占位。` : '已关闭面板。');
  }

  function resetH() {
    setRegions(createHRegions());
    setBars({ left: 24, right: 76, middle: 46 });
    setNotice('已恢复标准 H 型：三条栏重新居中，四个区域恢复为空白占位。');
  }

  return (
    <section className="panel-lab" data-testid="panel-lab">
      <header className="panel-lab-topbar">
        <div>
          <span className="eyebrow">PANEL FRAMEWORK LAB</span>
          <strong>H 型空白占位</strong>
          <small>{count} 个区域面板</small>
        </div>
        <div className="panel-lab-actions">
          <button type="button" aria-pressed="true" data-testid="lab-mode-h">
            H 型框架
          </button>
          <button type="button" disabled title="标准 H 型稳定后接入">
            十字变种（后续）
          </button>
          <button type="button" disabled title="标准 H 型稳定后接入">
            一字变种（后续）
          </button>
          <button type="button" onClick={resetH}>
            重置 H 型
          </button>
          <button type="button" className="primary" onClick={onClose}>
            返回应用
          </button>
        </div>
      </header>
      <div className="panel-lab-note" role="status">
        <span className="tag">H 型规则</span>
        <span>{notice}</span>
      </div>
      <div className="panel-lab-canvas">
        <HFrame
          regions={regions}
          bars={bars}
          onBars={setBars}
          onSplit={addPanel}
          onClose={removePanel}
          onResize={(region, splitId, index, delta) =>
            setRegions((current) => ({
              ...current,
              [region]: resizePair(current[region], splitId, index, delta),
            }))
          }
        />
      </div>
      <footer className="panel-lab-footer">
        <span>左竖栏：改左区与中区宽度。</span>
        <span>右竖栏：改右区与中区宽度。</span>
        <span>中横栏：只改中上／中下，不改变左右区。</span>
        <span>区域内可继续拆分。</span>
        <span>十字／一字变种待标准 H 型确认后接入。</span>
      </footer>
    </section>
  );
}
