import { LeafCommands, LeafMenuItems } from './LeafCommands';
import { WorkspacePopover } from './WorkspacePopover';
import { TimelineWindowContext } from './TimelineWindowControls';
import { useContext, type ReactNode } from 'react';
import { LocalTree } from './LocalTree';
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
  omitContent = false,
  layout,
  patch,
  children,
}: {
  region: HRegionKey;
  omitContent?: boolean;
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>) => void;
  children: ReactNode;
}) {
  const timelineWindow = useContext(TimelineWindowContext);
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
  const shownTree = omitContent ? closePanel(tree, contentId) : tree;
  if (!shownTree) return null;
  return (
    <LocalTree
      node={shownTree}
      onResize={(id, index, delta) => update(resizePair(tree, id, index, delta))}
      renderLeaf={(leaf) => (
        <div className="page-region-leaf" data-page-leaf={leaf.id}>
          <LeafCommands.Provider
            value={{ split: (direction) => split(leaf.id, direction), close: () => close(leaf.id) }}
          >
            {!(leaf.id === contentId && (region === 'left' || region === 'right')) && (
              <div className="workspace-panel-heading">
                <span className="page-leaf-title">
                  {leaf.id !== contentId ? '空白面板' : region === 'top' ? '画布' : '时间线'}
                </span>
                <div className="workspace-panel-actions">
                  <WorkspacePopover label="添加分格" trigger="＋">
                    {(dismiss) => <LeafMenuItems kind="split" dismiss={dismiss} />}
                  </WorkspacePopover>
                  <WorkspacePopover label="面板操作" trigger="⋯">
                    {(dismiss) => (
                      <>
                        {region === 'bottom' && leaf.id === contentId && timelineWindow && (
                          <button
                            type="button"
                            onClick={() => {
                              dismiss();
                              timelineWindow.detach();
                            }}
                          >
                            拆出时间线
                          </button>
                        )}
                        <LeafMenuItems kind="close" dismiss={dismiss} />
                      </>
                    )}
                  </WorkspacePopover>
                </div>
              </div>
            )}
            {leaf.id === contentId ? children : <div className="page-region-placeholder" />}
          </LeafCommands.Provider>
        </div>
      )}
    />
  );
}
