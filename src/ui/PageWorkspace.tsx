import { useEffect, useRef } from 'react';
import { WorkspacePanelGroup } from './WorkspacePanelGroup';
import { WorkspaceFrame } from './WorkspaceFrame';
import type { useWorkspaceLayout } from './useWorkspaceLayout';
import type { Command, Layer, Page, Project } from '../core/project';
import { AssetLibrary } from './AssetLibrary';
import { PageInspector } from './PageInspector';
import { Scene } from './Scene';

/** Page editing workspace: library, canvas and property inspector. */
export function PageWorkspace({
  project,
  page,
  layer,
  selectedLayerId,
  workspace,
  missing,
  onSelectLayer,
  onAddLayer,
  onImport,
  onImportFolder,
  onPlay,
  onStop,
  onCommand,
}: {
  project: Project;
  page: Page;
  layer: Layer | undefined;
  selectedLayerId: string;
  workspace: Pick<
    ReturnType<typeof useWorkspaceLayout>,
    'layout' | 'patch' | 'selectPanel' | 'placePanel'
  >;
  missing: string[];
  onSelectLayer: (layerId: string) => void;
  onAddLayer: (kind: 'text' | 'image', assetId?: string) => void;
  onImport: () => void;
  onImportFolder: () => void;
  onPlay: (assetId: string) => void;
  onStop: () => void;
  onCommand: (command: Command) => void;
}) {
  const previousLayer = useRef(selectedLayerId);
  useEffect(() => {
    if (previousLayer.current !== selectedLayerId)
      workspace.selectPanel(selectedLayerId ? 'layer' : 'page');
    previousLayer.current = selectedLayerId;
  }, [selectedLayerId, workspace.selectPanel]);
  function renderPanel(id: string) {
    return id === 'layers' || id === 'assets' ? (
      <AssetLibrary
        showTabs={false}
        project={project}
        page={page}
        selectedLayerId={selectedLayerId}
        tab={id}
        missing={missing}
        onTab={workspace.selectPanel}
        onSelectLayer={onSelectLayer}
        onAddLayer={onAddLayer}
        onImport={onImport}
        onImportFolder={onImportFolder}
        onPlay={onPlay}
        onStop={onStop}
        onCommand={onCommand}
      />
    ) : (
      <PageInspector
        tab={id}
        project={project}
        page={page}
        layer={layer}
        missing={missing}
        onCommand={onCommand}
        onPlay={onPlay}
        onStop={onStop}
        onSelectLayer={onSelectLayer}
      />
    );
  }
  const group = (side: 'left' | 'right') => (
    <WorkspacePanelGroup
      mode="page"
      side={side}
      panels={workspace.layout[side === 'left' ? 'leftPanels' : 'rightPanels']}
      active={workspace.layout[side === 'left' ? 'leftTab' : 'rightTab']}
      onSelect={workspace.selectPanel}
      layout={workspace.layout}
      onPlace={workspace.placePanel}
      onCollapse={(collapsed) =>
        workspace.patch({ [side === 'left' ? 'leftCollapsed' : 'rightCollapsed']: collapsed })
      }
      renderPanel={renderPanel}
    />
  );
  return (
    <WorkspaceFrame mode="page" {...workspace}>
      {group('left')}
      <main className="editor-canvas">
        <div className="canvas-caption">
          <span>{page.name}</span>
          <span>
            {project.width} × {project.height}
          </span>
        </div>
        <Scene
          project={project}
          page={page}
          missing={missing}
          editing
          selected={selectedLayerId}
          onSelect={onSelectLayer}
          onMove={(layerId, patch) =>
            onCommand({ type: 'layer.patch', pageId: page.id, layerId, patch })
          }
        />
        <div className="canvas-hint">拖动图层定位 · 右下角调整尺寸 · Ctrl+Z 撤销</div>
      </main>
      {group('right')}
    </WorkspaceFrame>
  );
}
