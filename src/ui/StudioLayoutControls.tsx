import type { WorkspaceController } from './useWorkspaceLayout';

/** 「面板」菜单里的素材处理分区控制：左右栏折叠与栏宽恢复。 */
export function StudioLayoutControls({ workspace }: { workspace: WorkspaceController }) {
  const { layout } = workspace;
  return (
    <div className="studio-layout-controls" aria-label="素材处理分区">
      <div className="workspace-menu-heading">素材处理分区</div>
      <button
        type="button"
        aria-pressed={!layout.leftCollapsed}
        onClick={() => workspace.patch({ leftCollapsed: !layout.leftCollapsed })}
      >
        {layout.leftCollapsed ? '展开左侧栏' : '收起左侧栏'}
      </button>
      <button
        type="button"
        aria-pressed={!layout.rightCollapsed}
        onClick={() => workspace.patch({ rightCollapsed: !layout.rightCollapsed })}
      >
        {layout.rightCollapsed ? '展开右侧栏' : '收起右侧栏'}
      </button>
      <button type="button" onClick={() => workspace.patch({ leftWidth: 210, rightWidth: 265 })}>
        恢复默认栏宽
      </button>
      <p className="workspace-menu-note">拖动画布两侧分隔线调整栏宽，双击分隔线恢复默认。</p>
    </div>
  );
}
