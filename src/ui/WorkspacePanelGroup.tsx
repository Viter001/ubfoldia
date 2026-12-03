import { LeafMenuItems } from './LeafCommands';
import { useId, type ReactNode } from 'react';
import {
  PANEL_REGISTRY,
  treeModules,
  type WorkspaceMode,
  type WorkspaceLayout,
  type PanelPlacement,
} from './workspaceLayout';
import { PanelTabs } from './WorkspaceFrame';
import { WorkspacePopover } from './WorkspacePopover';
import type { ModuleDropTarget } from './moduleDrag';

export function panelTitle(id: string, mode: WorkspaceMode) {
  return mode === 'flow' && id === 'page'
    ? '页面与出口'
    : (PANEL_REGISTRY.find((panel) => panel.id === id)?.title ?? id);
}

export function WorkspacePanelGroup({
  mode,
  side,
  pageTitle,
  panels,
  active,
  onSelect,
  renderPanel,
  layout,
  onPlace,
  onCollapse,
  onModuleDrop,
}: {
  mode: WorkspaceMode;
  side: 'left' | 'right';
  pageTitle?: string;
  panels: string[];
  active: string;
  onSelect: (id: string) => void;
  renderPanel: (id: string) => ReactNode;
  layout: WorkspaceLayout;
  onPlace: (id: string, side: PanelPlacement) => void;
  onCollapse: (collapsed: boolean) => void;
  /** Enables tab dragging and marks this group as a drop target. */
  onModuleDrop?: (id: string, target: ModuleDropTarget) => void;
}) {
  const labelFor = (id: string) => (id === 'page' && pageTitle ? pageTitle : panelTitle(id, mode));
  const prefix = useId();
  const sideName = side === 'left' ? '左侧' : '右侧';
  const other = side === 'left' ? 'right' : 'left';
  const collapsed = layout[side === 'left' ? 'leftCollapsed' : 'rightCollapsed'];
  const rail = collapsed || !panels.length;
  const hostedLeaves = treeModules(layout.regionTrees);
  return (
    <div
      className={`workspace-panel-group${rail ? ' workspace-panel-rail' : ''}`}
      data-side={side}
      {...(onModuleDrop ? { 'data-module-drop': 'group', 'data-module-side': side } : {})}
    >
      <div className="workspace-panel-heading">
        {!rail && (
          <PanelTabs
            items={panels.map((id) => [id, labelFor(id)])}
            value={active}
            onChange={onSelect}
            label={`${sideName}面板`}
            idPrefix={prefix}
            onModuleDrop={onModuleDrop}
          />
        )}
        {rail && panels.length > 0 && (
          <button
            type="button"
            className="workspace-restore"
            aria-label={`展开${sideName}栏`}
            title={`展开${sideName}栏`}
            onClick={() => onCollapse(false)}
          >
            {side === 'left' ? '»' : '«'}
          </button>
        )}
        <div className="workspace-panel-actions">
          <WorkspacePopover label={`向${sideName}栏添加面板`} trigger="＋">
            {(close) => (
              <>
                <LeafMenuItems kind="split" dismiss={close} />
                <div className="workspace-menu-heading">添加到{sideName}栏</div>
                {PANEL_REGISTRY.filter(
                  (panel) => panel.modes.includes(mode) && !panel.pinnedRegion,
                ).map((panel) => {
                  const exists = panels.includes(panel.id);
                  const elsewhere =
                    layout[other === 'left' ? 'leftPanels' : 'rightPanels'].includes(panel.id) ||
                    layout.bottomPanels?.includes(panel.id) ||
                    hostedLeaves.has(panel.id);
                  return (
                    <button
                      key={panel.id}
                      type="button"
                      disabled={exists}
                      onClick={() => {
                        onPlace(panel.id, side);
                        close();
                      }}
                    >
                      <span>{labelFor(panel.id)}</span>
                      <small>{exists ? '已在本栏' : elsewhere ? '移至本栏' : '打开'}</small>
                    </button>
                  );
                })}
              </>
            )}
          </WorkspacePopover>
          {!rail && (
            <WorkspacePopover label={`${sideName}面板操作`} trigger="⋯">
              {(close) => (
                <>
                  <div className="workspace-menu-heading">{labelFor(active)}</div>
                  <button
                    type="button"
                    onClick={() => {
                      onPlace(active, 'hidden');
                      close();
                    }}
                  >
                    关闭面板
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onPlace(active, other);
                      close();
                    }}
                  >
                    移到{side === 'left' ? '右侧' : '左侧'}
                  </button>
                  {mode === 'page' && (
                    <button
                      type="button"
                      onClick={() => {
                        onPlace(active, 'bottom');
                        close();
                      }}
                    >
                      移至中下区
                    </button>
                  )}
                  <LeafMenuItems kind="close" dismiss={close} label="关闭分格" />
                  <hr />
                  <button
                    type="button"
                    onClick={() => {
                      onCollapse(true);
                      close();
                    }}
                  >
                    收起{sideName}栏
                  </button>
                </>
              )}
            </WorkspacePopover>
          )}
        </div>
      </div>
      {!rail &&
        panels
          .filter((id) => id === active)
          .map((id) => (
            <div
              key={id}
              className="workspace-panel-body"
              role="tabpanel"
              id={`${prefix}-panel-${id}`}
              aria-labelledby={`${prefix}-tab-${id}`}
              tabIndex={0}
            >
              {renderPanel(id)}
            </div>
          ))}
    </div>
  );
}
