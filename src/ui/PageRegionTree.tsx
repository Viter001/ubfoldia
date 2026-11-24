import { LeafCommands, LeafMenuItems } from './LeafCommands';
import { WorkspacePopover } from './WorkspacePopover';
import { TimelineWindowContext } from './TimelineWindowControls';
import { useContext, useId, type ReactNode } from 'react';
import { LocalTree } from './LocalTree';
import { H_REGIONS, type HRegionKey } from './hFrame';
import { togglePageRegion } from './pageFrame';
import {
  activateLeafModule,
  closePanel,
  collectPanels,
  leafActive,
  leafModules,
  makePanel,
  resizePair,
  splitPanel,
  type LabNode,
  type LabSplitDirection,
} from './panel-lab';
import {
  PANEL_REGISTRY,
  movePanelToLeaf,
  movePanelToSide,
  panelTitleFor,
  treeModules,
  type WorkspaceLayout,
} from './workspaceLayout';
import type { ModuleDropTarget } from './moduleDrag';
import { PanelTabs } from './WorkspaceFrame';

export function PageRegionTree({
  region,
  omitContent = false,
  layout,
  patch,
  renderModule,
  onModuleDrop,
  children,
}: {
  region: HRegionKey;
  omitContent?: boolean;
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>) => void;
  /** Renders one registered module inside a leaf that received it. */
  renderModule?: (id: string) => ReactNode;
  /** Enables dragging module tabs out of a leaf group and receiving them elsewhere. */
  onModuleDrop?: (id: string, target: ModuleDropTarget) => void;
  children: ReactNode;
}) {
  const timelineWindow = useContext(TimelineWindowContext);
  const prefix = useId();
  const base = 'content-' + region;
  const tree = layout.regionTrees?.[region] ?? makePanel(base, H_REGIONS[region].title, 0);
  const leaves = collectPanels(tree);
  const contentId = leaves.find((leaf) => leaf.id === base)?.id ?? leaves[0].id;
  const hosted = treeModules(layout.regionTrees);
  for (const id of [...layout.leftPanels, ...layout.rightPanels]) hosted.add(id);

  function update(next: LabNode | null) {
    const regionTrees = { ...layout.regionTrees };
    if (next?.type === 'split') regionTrees[region] = next;
    else {
      delete regionTrees[region];
      // A split that collapses onto module tabs hands every one of them back to its default
      // tab group instead of losing the assignment with the tree.
      const lost = next?.type === 'panel' ? leafModules(next) : [];
      if (lost.length) {
        let moved: WorkspaceLayout = { ...layout, regionTrees: undefined };
        for (const moduleId of lost) {
          const side =
            PANEL_REGISTRY.find((panel) => panel.id === moduleId)?.defaultSide ?? 'right';
          moved = movePanelToSide(moved, 'page', moduleId, side);
        }
        patch(moved);
        return;
      }
    }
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

  function migrate(leafId: string, id: string) {
    patch(movePanelToLeaf(layout, 'page', region, leafId, id));
  }

  const close = (id: string) => update(closePanel(tree, id));
  const shownTree = omitContent ? closePanel(tree, contentId) : tree;
  if (!shownTree) return null;
  return (
    <LocalTree
      node={shownTree}
      onResize={(id, index, delta) => update(resizePair(tree, id, index, delta))}
      renderLeaf={(leaf) => {
        const isContent = leaf.id === contentId;
        const modules = isContent ? [] : leafModules(leaf);
        const active = isContent ? undefined : leafActive(leaf);
        const blank = !isContent && !modules.length;
        const heading = !(isContent && (region === 'left' || region === 'right'));
        const title = isContent
          ? region === 'top'
            ? '画布'
            : '时间线'
          : active
            ? panelTitleFor(active)
            : '空白面板';
        return (
          <div
            className={`page-region-leaf${blank ? ' page-region-blank' : ''}${modules.length ? ' page-region-group' : ''}`}
            data-page-leaf={leaf.id}
            {...(modules.length ? { 'data-page-modules': modules.join(' ') } : {})}
            {...(!isContent
              ? {
                  'data-module-drop': 'leaf',
                  'data-drop-region': region,
                  'data-drop-leaf': leaf.id,
                }
              : {})}
          >
            <LeafCommands.Provider
              value={{
                split: (direction) => split(leaf.id, direction),
                close: () => close(leaf.id),
              }}
            >
              {heading && (
                <div className="workspace-panel-heading">
                  {modules.length ? (
                    <PanelTabs
                      items={modules.map((id) => [id, panelTitleFor(id)] as [string, string])}
                      value={active ?? ''}
                      onChange={(id) => {
                        const next = activateLeafModule(tree, leaf.id, id);
                        if (next !== tree) update(next);
                      }}
                      label={`${H_REGIONS[region].title}分格`}
                      idPrefix={prefix}
                      onModuleDrop={onModuleDrop}
                    />
                  ) : (
                    <span className="page-leaf-title">{title}</span>
                  )}
                  <div className="workspace-panel-actions">
                    <WorkspacePopover label="添加分格" trigger="＋">
                      {(dismiss) => (
                        <>
                          <LeafMenuItems kind="split" dismiss={dismiss} />
                          {blank && (
                            <>
                              <div className="workspace-menu-heading">迁入模块</div>
                              {PANEL_REGISTRY.filter((panel) => panel.modes.includes('page')).map(
                                (panel) => (
                                  <button
                                    key={panel.id}
                                    type="button"
                                    onClick={() => {
                                      dismiss();
                                      migrate(leaf.id, panel.id);
                                    }}
                                  >
                                    <span>{panel.title}</span>
                                    <small>{hosted.has(panel.id) ? '移至本格' : '打开'}</small>
                                  </button>
                                ),
                              )}
                            </>
                          )}
                        </>
                      )}
                    </WorkspacePopover>
                    <WorkspacePopover label="面板操作" trigger="⋯">
                      {(dismiss) => (
                        <>
                          {region === 'bottom' && isContent && timelineWindow && (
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
              {isContent ? (
                children
              ) : active ? (
                <div
                  className="page-region-module"
                  data-page-module={active}
                  role="tabpanel"
                  id={`${prefix}-panel-${active}`}
                  aria-labelledby={`${prefix}-tab-${active}`}
                  tabIndex={0}
                >
                  {renderModule ? renderModule(active) : null}
                </div>
              ) : (
                <div className="page-region-placeholder">
                  <small>空白面板 · 从 ＋ 迁入或拖入模块标签</small>
                </div>
              )}
            </LeafCommands.Provider>
          </div>
        );
      }}
    />
  );
}
