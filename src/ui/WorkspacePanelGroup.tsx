import { useId, type ReactNode } from 'react';
import { PANEL_REGISTRY, type WorkspaceMode } from './workspaceLayout';
import { PanelTabs } from './WorkspaceFrame';

export function panelTitle(id: string, mode: WorkspaceMode) {
  return mode === 'flow' && id === 'page'
    ? '页面与出口'
    : (PANEL_REGISTRY.find((panel) => panel.id === id)?.title ?? id);
}

export function WorkspacePanelGroup({
  mode,
  side,
  panels,
  active,
  onSelect,
  renderPanel,
}: {
  mode: WorkspaceMode;
  side: 'left' | 'right';
  panels: string[];
  active: string;
  onSelect: (id: string) => void;
  renderPanel: (id: string) => ReactNode;
}) {
  const prefix = useId();
  return (
    <div className="workspace-panel-group" data-side={side}>
      <PanelTabs
        items={panels.map((id) => [id, panelTitle(id, mode)])}
        value={active}
        onChange={onSelect}
        label={side === 'left' ? '左侧面板' : '右侧面板'}
        idPrefix={prefix}
      />
      {panels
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
