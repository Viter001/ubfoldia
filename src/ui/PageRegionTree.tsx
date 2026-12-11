import { LeafCommands, LeafMenuItems } from './LeafCommands';
import { WorkspacePopover } from './WorkspacePopover';
import { TimelineWindowContext } from './TimelineWindowControls';
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { LocalTree } from './LocalTree';
import { H_REGIONS, type HRegionKey } from './hFrame';
import { togglePageRegion } from './pageFrame';
import {
  activateLeafModule,
  closePanel,
  collectPanels,
  compactChromeGrip,
  leafActive,
  leafModules,
  makePanel,
  resizePair,
  resizePairByIds,
  splitPanel,
  type LabNode,
  type LabResizeOptions,
  type LabSplitDirection,
} from './panel-lab';
import {
  PANEL_REGISTRY,
  PINNED_BOTTOM_IDS,
  movePanelToLeaf,
  movePanelToSide,
  panelTitleFor,
  placePanel,
  treeModules,
  type PanelPlacement,
  type WorkspaceLayout,
} from './workspaceLayout';
import type { ModuleDropTarget } from './moduleDrag';
import { PanelTabs } from './WorkspaceFrame';

/**
 * The tab strip of one region leaf. A compact leaf measures its own usable width and only
 * trades the 28px bar for the 10px grab strip while that width stays under the threshold;
 * the existing PanelTabs keep the focusable, named and pointer-draggable tab contract.
 */
function LeafHeading({
  compact,
  children,
}: {
  compact: boolean;
  children: (narrow: boolean) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | undefined>(undefined);
  useEffect(() => {
    const element = ref.current;
    if (!compact || !element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const border = entry.borderBoxSize?.[0]?.inlineSize;
      setWidth(border ?? entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [compact]);
  const narrow = compactChromeGrip(width, compact);
  return (
    <div
      ref={ref}
      className={`workspace-panel-heading${compact ? ' page-leaf-heading-compact' : ''}${
        narrow ? ' page-leaf-heading-grip' : ''
      }`}
    >
      {children(narrow)}
    </div>
  );
}

export function PageRegionTree({
  region,
  layout,
  patch,
  renderModule,
  onModuleDrop,
  detachedTimeline = false,
  onPlace,
  children,
}: {
  region: HRegionKey;
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>) => void;
  /** Renders one registered module inside a leaf that received it. */
  renderModule?: (id: string) => ReactNode;
  /** Enables dragging module tabs out of a leaf group and receiving them elsewhere. */
  onModuleDrop?: (id: string, target: ModuleDropTarget) => void;
  /** The center-bottom content leaf temporarily omits the detached timeline tab. */
  detachedTimeline?: boolean;
  /** Places a module in a named target; defaults to the same local layout move. */
  onPlace?: (id: string, side: PanelPlacement) => void;
  children: ReactNode;
}) {
  const timelineWindow = useContext(TimelineWindowContext);
  const prefix = useId();
  const base = 'content-' + region;
  const tree = layout.regionTrees?.[region] ?? makePanel(base, H_REGIONS[region].title, 0);
  const leaves = collectPanels(tree);
  const contentId = leaves.find((leaf) => leaf.id === base)?.id ?? leaves[0].id;
  const hosted = treeModules(layout.regionTrees);
  for (const id of [...layout.leftPanels, ...layout.rightPanels, ...(layout.bottomPanels ?? [])]) {
    hosted.add(id);
  }

  // The center-bottom content leaf doubles as the tab group that hosts the timeline and
  // every other module parked there; a detached timeline only drops its own tab.
  const bottomTabs = region === 'bottom';
  const bottomPanels = layout.bottomPanels ?? ['timeline'];
  const visibleBottomPanels = bottomTabs
    ? bottomPanels.filter((id) => !(detachedTimeline && id === 'timeline'))
    : [];
  const activeBottom = visibleBottomPanels.includes(layout.bottomTab ?? '')
    ? (layout.bottomTab ?? '')
    : (visibleBottomPanels[0] ?? '');

  function place(id: string, side: PanelPlacement) {
    if (onPlace) onPlace(id, side);
    else {
      const next = placePanel(layout, 'page', id, side);
      patch({ ...next, regionTrees: next.regionTrees, bottomCollapsed: next.bottomCollapsed });
    }
  }

  function update(next: LabNode | null) {
    const regionTrees = { ...layout.regionTrees };
    if (next?.type === 'split') regionTrees[region] = next;
    else {
      delete regionTrees[region];
      // A split that collapses onto module tabs hands every one of them back to its default
      // tab group instead of losing the assignment with the tree, while preserving splits in
      // every other H region.
      const lost = next?.type === 'panel' ? leafModules(next) : [];
      if (lost.length) {
        const remaining = Object.keys(regionTrees).length ? regionTrees : undefined;
        let moved: WorkspaceLayout = { ...layout, regionTrees: remaining };
        for (const moduleId of lost) {
          const side =
            PANEL_REGISTRY.find((panel) => panel.id === moduleId)?.defaultSide ?? 'right';
          moved = movePanelToSide(moved, 'page', moduleId, side);
        }
        patch({
          ...moved,
          regionTrees: moved.regionTrees,
          bottomCollapsed: moved.bottomCollapsed,
        });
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
    const next = movePanelToLeaf(layout, 'page', region, leafId, id);
    patch({ ...next, regionTrees: next.regionTrees });
  }

  const close = (id: string) => update(closePanel(tree, id));
  // A detached timeline with no other center-bottom module leaves nothing to host here.
  const hideContent = bottomTabs && !visibleBottomPanels.length;
  const shownTree = hideContent ? closePanel(tree, contentId) : tree;
  if (!shownTree) return null;

  function findSplit(node: LabNode, id: string): Extract<LabNode, { type: 'split' }> | null {
    if (node.type !== 'split') return null;
    if (node.id === id) return node;
    for (const child of node.children) {
      const found = findSplit(child.node, id);
      if (found) return found;
    }
    return null;
  }

  function resizeVisibleSplit(
    splitId: string,
    shownIndex: number,
    delta: number,
    options?: LabResizeOptions,
  ) {
    if (!hideContent || !shownTree) {
      update(resizePair(tree, splitId, shownIndex, delta, options));
      return;
    }
    const visibleSplit = findSplit(shownTree, splitId);
    const leftId = visibleSplit?.children[shownIndex]?.id;
    const rightId = visibleSplit?.children[shownIndex + 1]?.id;
    if (leftId && rightId) {
      update(resizePairByIds(tree, splitId, leftId, rightId, delta, options));
      return;
    }
    update(resizePair(tree, splitId, shownIndex, delta, options));
  }

  return (
    <LocalTree
      node={shownTree}
      onResize={resizeVisibleSplit}
      renderLeaf={(leaf) => {
        const isContent = leaf.id === contentId;
        const modules = isContent ? [] : leafModules(leaf);
        const active = isContent ? undefined : leafActive(leaf);
        const blank = !isContent && !modules.length;
        const bottomContent = isContent && bottomTabs;
        const bottomHasTabs = bottomContent && visibleBottomPanels.length > 0;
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
            className={`page-region-leaf${blank ? ' page-region-blank' : ''}${
              modules.length || bottomHasTabs ? ' page-region-group' : ''
            }${leaf.chrome === 'compact' ? ' page-region-compact' : ''}`}
            data-page-leaf={leaf.id}
            {...(modules.length ? { 'data-page-modules': modules.join(' ') } : {})}
            {...(!isContent
              ? {
                  'data-module-drop': 'leaf',
                  'data-drop-region': region,
                  'data-drop-leaf': leaf.id,
                }
              : bottomContent && onModuleDrop
                ? { 'data-module-drop': 'group', 'data-module-side': 'bottom' }
                : {})}
          >
            <LeafCommands.Provider
              value={{
                split: (direction) => split(leaf.id, direction),
                close: () => close(leaf.id),
              }}
            >
              {heading && (
                <LeafHeading
                  compact={
                    leaf.chrome === 'compact' && (modules.length === 0 || modules.includes('tools'))
                  }
                >
                  {(narrow) => (
                    <>
                      {bottomHasTabs ? (
                        <PanelTabs
                          items={visibleBottomPanels.map(
                            (id) => [id, panelTitleFor(id)] as [string, string],
                          )}
                          value={activeBottom}
                          onChange={(id) => patch({ bottomTab: id })}
                          label="中下区面板"
                          idPrefix={prefix}
                          onModuleDrop={onModuleDrop}
                          nonDraggableIds={PINNED_BOTTOM_IDS}
                        />
                      ) : modules.length ? (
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
                      {!narrow && (
                        <div className="workspace-panel-actions">
                          <WorkspacePopover label="添加分格" trigger="＋">
                            {(dismiss) => (
                              <>
                                <LeafMenuItems kind="split" dismiss={dismiss} />
                                {bottomContent && (
                                  <>
                                    <div className="workspace-menu-heading">添加到中下区</div>
                                    {PANEL_REGISTRY.filter(
                                      (panel) =>
                                        panel.modes.includes('page') && !panel.pinnedRegion,
                                    ).map((panel) => {
                                      const exists = bottomPanels.includes(panel.id);
                                      return (
                                        <button
                                          key={panel.id}
                                          type="button"
                                          disabled={exists}
                                          onClick={() => {
                                            dismiss();
                                            place(panel.id, 'bottom');
                                          }}
                                        >
                                          <span>{panel.title}</span>
                                          <small>
                                            {exists
                                              ? '已在中下区'
                                              : hosted.has(panel.id)
                                                ? '移至中下区'
                                                : '打开'}
                                          </small>
                                        </button>
                                      );
                                    })}
                                  </>
                                )}
                                {blank && (
                                  <>
                                    <div className="workspace-menu-heading">迁入模块</div>
                                    {PANEL_REGISTRY.filter(
                                      (panel) =>
                                        panel.modes.includes('page') && !panel.pinnedRegion,
                                    ).map((panel) => (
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
                                    ))}
                                  </>
                                )}
                              </>
                            )}
                          </WorkspacePopover>
                          <WorkspacePopover label="面板操作" trigger="⋯">
                            {(dismiss) => (
                              <>
                                {bottomContent &&
                                  (activeBottom === 'timeline' ? (
                                    timelineWindow && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          dismiss();
                                          timelineWindow.detach();
                                        }}
                                      >
                                        拆出时间线
                                      </button>
                                    )
                                  ) : activeBottom ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          dismiss();
                                          place(activeBottom, 'hidden');
                                        }}
                                      >
                                        关闭当前标签
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          dismiss();
                                          place(activeBottom, 'right');
                                        }}
                                      >
                                        移至右侧栏
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          dismiss();
                                          place(activeBottom, 'left');
                                        }}
                                      >
                                        移至左侧栏
                                      </button>
                                    </>
                                  ) : null)}
                                <LeafMenuItems kind="close" dismiss={dismiss} />
                              </>
                            )}
                          </WorkspacePopover>
                        </div>
                      )}
                    </>
                  )}
                </LeafHeading>
              )}
              {isContent ? (
                bottomContent ? (
                  activeBottom === 'timeline' && !detachedTimeline ? (
                    children
                  ) : activeBottom ? (
                    <div
                      key={activeBottom}
                      className="page-region-module"
                      data-page-module={activeBottom}
                      role="tabpanel"
                      id={`${prefix}-panel-${activeBottom}`}
                      aria-labelledby={`${prefix}-tab-${activeBottom}`}
                      tabIndex={0}
                    >
                      {renderModule ? renderModule(activeBottom) : null}
                    </div>
                  ) : null
                ) : (
                  children
                )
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
