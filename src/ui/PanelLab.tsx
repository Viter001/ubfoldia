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
import {
  DEFAULT_BARS,
  DEFAULT_SIDE_SPLIT,
  H_REGION_ORDER,
  H_REGIONS,
  MAX_MIDDLE,
  MAX_REGION,
  MAX_SIDE,
  MIN_MIDDLE,
  MIN_REGION,
  MIN_SIDE,
  clamp,
  layoutHFrame,
  withBar,
  type BarKind,
  type FrameBarKind,
  type HBars,
  type HRegionKey,
  type HVisibility,
} from './hFrame';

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
  onSplit,
  onClose,
  onResize,
}: {
  node: LabNode;
  renderLeaf?: (panel: LabPanel) => React.ReactNode;
  onSplit: (panelId: string, direction: LabSplitDirection) => void;
  onClose: (panelId: string) => void;
  onResize: (splitId: string, index: number, delta: number) => void;
}) {
  if (node.type === 'panel' && renderLeaf) return renderLeaf(node);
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
          <LocalTree
            renderLeaf={renderLeaf}
            node={child.node}
            onSplit={onSplit}
            onClose={onClose}
            onResize={onResize}
          />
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

type HRegionMap = Record<HRegionKey, LabNode | null>;

function createHRegions(): HRegionMap {
  return {
    left: makePanel('h-left', '左区', H_REGIONS.left.tone),
    top: makePanel('h-top', '中上区', H_REGIONS.top.tone),
    bottom: makePanel('h-bottom', '中下区', H_REGIONS.bottom.tone),
    right: makePanel('h-right', '右区', H_REGIONS.right.tone),
  };
}

function regionSwitchTitle(region: HRegionKey, open: boolean, hasTree: boolean) {
  const title = H_REGIONS[region].title;
  if (open) return `收起${title}（保留子树与分隔比例）`;
  if (hasTree) return `恢复${title}（还原子树与分隔比例）`;
  return `恢复${title}（新建空白占位）`;
}

function computeVisibility(regions: HRegionMap, hidden: HVisibility): HVisibility {
  return {
    left: !hidden.left && regions.left !== null,
    top: !hidden.top && regions.top !== null,
    bottom: !hidden.bottom && regions.bottom !== null,
    right: !hidden.right && regions.right !== null,
  };
}

type BarSpec = {
  kind: FrameBarKind;
  label: string;
  orientation: 'vertical' | 'horizontal';
  value: number;
  min: number;
  max: number;
  style: React.CSSProperties;
};

function HFrame({
  regions,
  visible,
  bars,
  sideSplit,
  onBars,
  onSideSplit,
  onSplit,
  onClose,
  onResize,
}: {
  regions: HRegionMap;
  visible: HVisibility;
  bars: HBars;
  sideSplit: number;
  onBars: (kind: BarKind, value: number) => void;
  onSideSplit: (value: number) => void;
  onSplit: (region: HRegionKey, panelId: string, direction: LabSplitDirection) => void;
  onClose: (region: HRegionKey, panelId: string) => void;
  onResize: (region: HRegionKey, splitId: string, index: number, delta: number) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    spec: BarSpec;
    clientX: number;
    clientY: number;
    width: number;
    height: number;
  } | null>(null);
  const layout = layoutHFrame(bars, visible, sideSplit);
  const anyVisible = H_REGION_ORDER.some((region) => visible[region]);

  const specs: BarSpec[] = [];
  if (layout.centerVisible && visible.left) {
    specs.push({
      kind: 'left',
      label: '左竖栏',
      orientation: 'vertical',
      value: bars.left,
      min: MIN_REGION,
      max: Math.max(MIN_REGION, bars.right - MIN_REGION),
      style: { left: `${bars.left}%` },
    });
  }
  if (layout.centerVisible && visible.right) {
    specs.push({
      kind: 'right',
      label: '右竖栏',
      orientation: 'vertical',
      value: bars.right,
      min: Math.min(MAX_REGION, Math.max(MIN_REGION, bars.left + MIN_REGION)),
      max: MAX_REGION,
      style: { left: `${bars.right}%` },
    });
  }
  if (visible.top && visible.bottom) {
    specs.push({
      kind: 'middle',
      label: '中横栏',
      orientation: 'horizontal',
      value: bars.middle,
      min: MIN_MIDDLE,
      max: MAX_MIDDLE,
      style: {
        left: `${layout.centerLeft}%`,
        width: `${layout.centerRight - layout.centerLeft}%`,
        top: `${bars.middle}%`,
      },
    });
  }
  if (!layout.centerVisible && visible.left && visible.right) {
    specs.push({
      kind: 'side',
      label: '侧区分隔栏',
      orientation: 'vertical',
      value: sideSplit,
      min: MIN_SIDE,
      max: MAX_SIDE,
      style: { left: `${sideSplit}%` },
    });
  }

  function commit(kind: FrameBarKind, value: number) {
    if (kind === 'side') onSideSplit(value);
    else onBars(kind, value);
  }

  function beginBar(spec: BarSpec, event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = frame.current?.getBoundingClientRect();
    drag.current = {
      spec,
      clientX: event.clientX,
      clientY: event.clientY,
      width: Math.max(1, rect?.width ?? 1),
      height: Math.max(1, rect?.height ?? 1),
    };
  }

  function moveBar(event: React.PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current) return;
    const { spec } = current;
    const dx = ((event.clientX - current.clientX) / current.width) * 100;
    const dy = ((event.clientY - current.clientY) / current.height) * 100;
    const delta = spec.orientation === 'horizontal' ? dy : dx;
    commit(spec.kind, clamp(spec.value + delta, spec.min, spec.max));
  }

  function endDrag() {
    drag.current = null;
  }

  function keyBar(spec: BarSpec, event: React.KeyboardEvent<HTMLDivElement>) {
    const negative =
      (spec.orientation === 'vertical' && event.key === 'ArrowLeft') ||
      (spec.orientation === 'horizontal' && event.key === 'ArrowUp');
    const positive =
      (spec.orientation === 'vertical' && event.key === 'ArrowRight') ||
      (spec.orientation === 'horizontal' && event.key === 'ArrowDown');
    if (!negative && !positive) return;
    event.preventDefault();
    const step = (positive ? 1 : -1) * (event.shiftKey ? 5 : 2);
    commit(spec.kind, clamp(spec.value + step, spec.min, spec.max));
  }

  return (
    <div className="lab-h-frame" ref={frame} data-testid="lab-h-frame">
      {H_REGION_ORDER.map((region) => {
        const node = regions[region];
        const rect = layout.regions[region];
        if (!node || !rect) return null;
        return (
          <div
            key={region}
            className={`lab-h-region lab-h-region-${region}`}
            data-testid={`lab-region-${region}`}
            style={{
              left: `${rect.left}%`,
              top: `${rect.top}%`,
              width: `${rect.width}%`,
              height: `${rect.height}%`,
            }}
          >
            <LocalTree
              node={node}
              onSplit={(panelId, direction) => onSplit(region, panelId, direction)}
              onClose={(panelId) => onClose(region, panelId)}
              onResize={(splitId, index, delta) => onResize(region, splitId, index, delta)}
            />
          </div>
        );
      })}
      {!anyVisible && (
        <div className="lab-h-empty" data-testid="lab-h-empty" role="status">
          <strong>四个区域都已收起</strong>
          <small>用顶栏「区域」开关恢复任意区域；保留的子树与分隔比例会原样回来。</small>
        </div>
      )}
      {specs.map((spec) => (
        <div
          key={spec.kind}
          className={`lab-h-bar lab-h-bar-${spec.kind}`}
          role="separator"
          tabIndex={0}
          title={spec.label}
          aria-label={spec.label}
          aria-orientation={spec.orientation}
          aria-valuenow={Math.round(spec.value)}
          aria-valuemin={spec.min}
          aria-valuemax={spec.max}
          data-testid={`lab-h-${spec.kind}-bar`}
          style={spec.style}
          onKeyDown={(event) => keyBar(spec, event)}
          onPointerDown={(event) => beginBar(spec, event)}
          onPointerMove={moveBar}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        />
      ))}
    </div>
  );
}

export function PanelLab({ onClose }: { onClose: () => void }) {
  const [regions, setRegions] = useState<HRegionMap>(() => createHRegions());
  const [hidden, setHidden] = useState<HVisibility>({
    left: false,
    top: false,
    bottom: false,
    right: false,
  });
  const [bars, setBars] = useState<HBars>(DEFAULT_BARS);
  const [sideSplit, setSideSplit] = useState(DEFAULT_SIDE_SPLIT);
  const [notice, setNotice] = useState(
    '整区可在顶栏随时收起或恢复：收起只隐藏区域，子树与分隔比例都保留；关闭某区最后一个面板时该区自动收起。',
  );
  const toggleRefs = useRef<Record<HRegionKey, HTMLButtonElement | null>>({
    left: null,
    top: null,
    bottom: null,
    right: null,
  });

  const visible = computeVisibility(regions, hidden);
  const openCount = H_REGION_ORDER.filter((region) => visible[region]).length;
  const count = H_REGION_ORDER.reduce((total, region) => {
    const node = regions[region];
    return total + (node ? collectPanels(node).length : 0);
  }, 0);

  function toggleRegion(region: HRegionKey) {
    const title = H_REGIONS[region].title;
    if (visible[region]) {
      setHidden((current) => ({ ...current, [region]: true }));
      setNotice(`已收起${title}；子树与分隔比例保留，可从顶栏区域开关恢复。`);
      return;
    }
    const restoring = regions[region] !== null;
    if (!restoring) {
      const fresh = makePanel(nextLabId('panel'), title, H_REGIONS[region].tone);
      setRegions((current) => ({ ...current, [region]: current[region] ?? fresh }));
    }
    setHidden((current) => ({ ...current, [region]: false }));
    setNotice(
      restoring
        ? `已恢复${title}，原有子树与分隔比例保持不变。`
        : `已恢复${title}，放入新的空白占位面板。`,
    );
  }

  function showAllRegions() {
    const fresh = new Map<HRegionKey, LabPanel>();
    for (const region of H_REGION_ORDER) {
      if (!regions[region])
        fresh.set(
          region,
          makePanel(nextLabId('panel'), H_REGIONS[region].title, H_REGIONS[region].tone),
        );
    }
    setRegions((current) => {
      const next = { ...current };
      for (const region of H_REGION_ORDER) {
        next[region] =
          next[region] ??
          fresh.get(region) ??
          makePanel(nextLabId('panel'), H_REGIONS[region].title, H_REGIONS[region].tone);
      }
      return next;
    });
    setHidden({ left: false, top: false, bottom: false, right: false });
    setNotice('已展开全部区域；保留的子树与分隔比例不变，缺失的区域补回空白占位。');
  }

  function addPanel(region: HRegionKey, panelId: string, direction: LabSplitDirection) {
    const node = regions[region];
    if (!node) return;
    const target = findPanel(node, panelId);
    if (!target) return;
    const panel = makePanel(
      nextLabId('panel'),
      `${H_REGIONS[region].title} P${collectPanels(node).length + 1}`,
      count,
    );
    const splitId = nextLabId('split');
    setRegions((current) => {
      const tree = current[region];
      if (!tree) return current;
      return { ...current, [region]: splitPanel(tree, panelId, direction, panel, splitId) };
    });
    setNotice(`已在${H_REGIONS[region].title}的 ${target.title} 内加入 ${panel.title}。`);
  }

  function removePanel(region: HRegionKey, panelId: string) {
    const node = regions[region];
    const target = node ? findPanel(node, panelId) : undefined;
    const nextTree = node ? closePanel(node, panelId) : null;
    if (nextTree) {
      setRegions((current) => {
        const tree = current[region];
        if (!tree) return current;
        return { ...current, [region]: closePanel(tree, panelId) ?? tree };
      });
      setNotice(
        target
          ? `已关闭 ${target.title}；${H_REGIONS[region].title}仍保留其他面板。`
          : '已关闭面板。',
      );
      return;
    }
    setRegions((current) => ({ ...current, [region]: null }));
    setHidden((current) => ({ ...current, [region]: true }));
    setNotice(
      `已关闭${H_REGIONS[region].title}的最后一个面板，该区自动收起；可从顶栏区域开关恢复。`,
    );
    requestAnimationFrame(() => toggleRefs.current[region]?.focus());
  }

  function resetH() {
    setRegions(createHRegions());
    setHidden({ left: false, top: false, bottom: false, right: false });
    setBars(DEFAULT_BARS);
    setSideSplit(DEFAULT_SIDE_SPLIT);
    setNotice('已恢复标准 H 型：四个区域全部展开，三条分隔栏回到初始位置。');
  }

  return (
    <section className="panel-lab" data-testid="panel-lab">
      <header className="panel-lab-topbar">
        <div>
          <span className="eyebrow">PANEL FRAMEWORK LAB</span>
          <strong>H 型空白占位</strong>
          <small>
            {count} 个区域面板 · {openCount}/4 区域展开
          </small>
        </div>
        <div className="panel-lab-actions">
          <div className="lab-region-switches" role="group" aria-label="区域开关">
            <span className="lab-switch-label">区域</span>
            {H_REGION_ORDER.map((region) => {
              const open = visible[region];
              const title = H_REGIONS[region].title;
              const hasTree = regions[region] !== null;
              return (
                <button
                  key={region}
                  type="button"
                  className="lab-region-switch"
                  aria-pressed={open}
                  data-testid={`lab-toggle-${region}`}
                  title={regionSwitchTitle(region, open, hasTree)}
                  ref={(node) => {
                    toggleRefs.current[region] = node;
                  }}
                  onClick={() => toggleRegion(region)}
                >
                  {title}
                </button>
              );
            })}
            <button
              type="button"
              className="lab-region-all"
              data-testid="lab-toggle-all"
              disabled={openCount === H_REGION_ORDER.length}
              title="展开全部区域，保留原有子树与比例"
              onClick={showAllRegions}
            >
              全部恢复
            </button>
          </div>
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
          visible={visible}
          bars={bars}
          sideSplit={sideSplit}
          onBars={(kind, value) => setBars((current) => withBar(current, kind, value))}
          onSideSplit={setSideSplit}
          onSplit={addPanel}
          onClose={removePanel}
          onResize={(region, splitId, index, delta) =>
            setRegions((current) => {
              const tree = current[region];
              if (!tree) return current;
              return { ...current, [region]: resizePair(tree, splitId, index, delta) };
            })
          }
        />
      </div>
      <footer className="panel-lab-footer">
        <span>顶栏区域开关：随时收起或恢复任一区；子树与栏位比例保留，恢复后回到原位。</span>
        <span>左右都收起：中上／中下铺满，只剩一条可拖中横栏。</span>
        <span>中区全收起：左右区平分，可拖侧区分隔栏。</span>
        <span>关闭区域最后一个面板：该区自动收起，其余区域重排不留洞。</span>
        <span>区域内仍可继续拆分与拖动。</span>
      </footer>
    </section>
  );
}
