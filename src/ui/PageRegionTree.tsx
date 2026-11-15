import type { ReactNode } from 'react';
import { LocalTree } from './PanelLab';
import { H_REGIONS, type HRegionKey } from './hFrame';
import { togglePageRegion } from './pageFrame';
import {
  closePanel,
  collectPanels,
  makePanel,
  resizePair,
  splitPanel,
  type LabNode,
  type LabSplitDirection,
} from './panel-lab';
import type { WorkspaceLayout } from './workspaceLayout';

export function PageRegionTree({
  region,
  layout,
  patch,
  children,
}: {
  region: HRegionKey;
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>) => void;
  children: ReactNode;
}) {
  const base = 'content-' + region;
  const tree = layout.regionTrees?.[region] ?? makePanel(base, H_REGIONS[region].title, 0);
  const leaves = collectPanels(tree);
  const contentId = leaves.find((leaf) => leaf.id === base)?.id ?? leaves[0].id;
  function update(next: LabNode | null) {
    const regionTrees = { ...layout.regionTrees };
    if (next?.type === 'split') regionTrees[region] = next;
    else delete regionTrees[region];
    patch({ regionTrees, ...(!next && togglePageRegion(layout, 'page', region)) });
  }
  function split(id: string, direction: LabSplitDirection) {
    update(
      splitPanel(
        tree,
        id,
        direction,
        makePanel(crypto.randomUUID(), '空白面板', 0),
        crypto.randomUUID(),
      ),
    );
  }
  const close = (id: string) => update(closePanel(tree, id));
  return (
    <LocalTree
      node={tree}
      onSplit={split}
      onClose={close}
      onResize={(id, index, delta) => update(resizePair(tree, id, index, delta))}
      renderLeaf={(leaf) => (
        <div className="page-region-leaf" data-page-leaf={leaf.id}>
          {leaf.id === contentId ? (
            children
          ) : (
            <span className="page-region-placeholder">空白面板</span>
          )}
          <details className="page-leaf-menu">
            <summary aria-label={H_REGIONS[region].title + '面板布局'} title="面板布局">
              布局
            </summary>
            <div
              onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
            >
              <button type="button" onClick={() => split(leaf.id, 'right')}>
                左右拆分
              </button>
              <button type="button" onClick={() => split(leaf.id, 'down')}>
                上下拆分
              </button>
              <button type="button" onClick={() => close(leaf.id)}>
                关闭面板
              </button>
            </div>
          </details>
        </div>
      )}
    />
  );
}
