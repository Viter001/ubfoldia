import { createPortal } from 'react-dom';
import { useTimelineWindow } from './useTimelineWindow';
import { TimelineWindowContext } from './TimelineWindowControls';
import { useEffect, useRef, useState } from 'react';
import { WorkspacePanelGroup } from './WorkspacePanelGroup';
import { PageFrame } from './PageHFrame';
import type { useWorkspaceLayout } from './useWorkspaceLayout';
import {
  movePanelToLeaf,
  movePanelToSide,
  treeModules,
  type PanelPlacement,
} from './workspaceLayout';
import type { ModuleDropTarget } from './moduleDrag';
import type { Command, Layer, Page, Project } from '../core/project';
import { sampleLayerEffects, setPropertyValueAt } from '../core/effects';
import { AssetLibrary } from './AssetLibrary';
import { EffectControlsPanel } from './EffectControlsPanel';
import { PageInspector } from './PageInspector';
import { PageTimeline } from './PageTimeline';
import { Scene } from './Scene';

/** Page editing workspace: library, canvas, property inspector and in-page timeline. */
export function PageWorkspace({
  project,
  page,
  layer,
  selectedLayerId,
  selectedTrackId,
  time,
  onTime,
  onSelectTrack,
  workspace,
  missing,
  onSelectLayer,
  onAddLayer,
  onImport,
  onImportFolder,
  onCleanupAssets,
  onPlay,
  onStop,
  onCommand,
  importBusy,
  importHint,
  importPercent,
}: {
  project: Project;
  page: Page;
  layer: Layer | undefined;
  selectedLayerId: string;
  selectedTrackId: string;
  /** Shared playhead in page-local seconds. */
  time: number;
  onTime: (time: number) => void;
  onSelectTrack: (trackId: string) => void;
  workspace: Pick<
    ReturnType<typeof useWorkspaceLayout>,
    'layout' | 'patch' | 'selectPanel' | 'placePanel'
  >;
  missing: string[];
  onSelectLayer: (layerId: string) => void;
  onAddLayer: (kind: 'text' | 'image', assetId?: string) => void;
  onImport: () => void;
  onImportFolder: () => void;
  onCleanupAssets?: () => void;
  onPlay: (assetId: string) => void;
  onStop: () => void;
  onCommand: (command: Command) => void;
  /** Optional shared import lock/progress, wired by App when available. */
  importBusy?: boolean;
  importHint?: string;
  importPercent?: number | null;
}) {
  const tw = useTimelineWindow();
  const [compactHost, setCompactHost] = useState<HTMLDivElement | null>(null);
  const previousLayer = useRef(selectedLayerId);
  useEffect(() => {
    if (previousLayer.current !== selectedLayerId)
      workspace.selectPanel(selectedLayerId ? 'layer' : 'page');
    previousLayer.current = selectedLayerId;
  }, [selectedLayerId, workspace.selectPanel]);
  // Selecting a clip whose window does not contain the playhead would otherwise
  // leave the canvas showing nothing; bring the playhead to its start.
  const selectedLayer = page.layers.find((item) => item.id === selectedLayerId);
  const selectedStart = selectedLayer?.appearAt;
  const selectedEnd =
    selectedLayer?.duration === null || selectedLayer?.duration === undefined
      ? Number.POSITIVE_INFINITY
      : selectedLayer.appearAt + selectedLayer.duration;
  useEffect(() => {
    if (selectedLayer && (time < selectedLayer.appearAt || time >= selectedEnd))
      onTime(selectedLayer.appearAt);
    // The time is intentionally read only when the selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLayerId, selectedStart, selectedEnd]);
  function renderPanel(id: string) {
    if (id === 'layers' || id === 'assets') {
      return (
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
          onCleanupAssets={onCleanupAssets}
          onPlay={onPlay}
          onStop={onStop}
          onCommand={onCommand}
          importBusy={importBusy}
          importHint={importHint}
          importPercent={importPercent}
        />
      );
    }
    if (id === 'effects') {
      return (
        <EffectControlsPanel
          project={project}
          page={page}
          layer={layer}
          missing={missing}
          time={time}
          onTime={onTime}
          onCommand={onCommand}
        />
      );
    }
    return (
      <PageInspector
        time={time}
        onTime={onTime}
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
  function openEffectsPanel() {
    const hosted =
      workspace.layout.leftPanels.includes('effects') ||
      workspace.layout.rightPanels.includes('effects') ||
      (workspace.layout.bottomPanels ?? []).includes('effects') ||
      treeModules(workspace.layout.regionTrees).has('effects');
    if (hosted) workspace.selectPanel('effects');
    else placeModule('effects', 'bottom');
  }
  // Adding a module from a group menu also reclaims it from a split leaf.
  function placeModule(id: string, side: PanelPlacement) {
    if (side === 'hidden') workspace.placePanel(id, side);
    else workspace.patch(movePanelToSide(workspace.layout, 'page', id, side));
  }
  function dropModule(id: string, target: ModuleDropTarget) {
    if (target.kind === 'leaf')
      workspace.patch(movePanelToLeaf(workspace.layout, 'page', target.region, target.leafId, id));
    else workspace.patch(movePanelToSide(workspace.layout, 'page', id, target.side));
  }
  const group = (side: 'left' | 'right') => (
    <WorkspacePanelGroup
      mode="page"
      side={side}
      panels={workspace.layout[side === 'left' ? 'leftPanels' : 'rightPanels']}
      active={workspace.layout[side === 'left' ? 'leftTab' : 'rightTab']}
      onSelect={workspace.selectPanel}
      layout={workspace.layout}
      onPlace={placeModule}
      onCollapse={(collapsed) =>
        workspace.patch({ [side === 'left' ? 'leftCollapsed' : 'rightCollapsed']: collapsed })
      }
      renderPanel={renderPanel}
      onModuleDrop={dropModule}
    />
  );
  function moveLayer(layerId: string, patch: Partial<Layer>) {
    const target = page.layers.find((item) => item.id === layerId);
    // A paused canvas edit writes the current position keyframe when the layer
    // has enabled position animation; otherwise the drag changes base position.
    if (target && (patch.x !== undefined || patch.y !== undefined)) {
      const sampled = sampleLayerEffects(target, time);
      if (sampled.hasPositionAnimation) {
        const { x: baseX = target.x, y: baseY = target.y, ...rest } = patch;
        const nextX = target.x + sampled.x + (baseX - target.x);
        const nextY = target.y + sampled.y + (baseY - target.y);
        const motionPatch = setPropertyValueAt(target, 'position', { x: nextX, y: nextY }, time);
        onCommand({
          type: 'layer.patch',
          pageId: page.id,
          layerId,
          patch: { ...rest, ...motionPatch },
        });
        return;
      }
    }
    onCommand({ type: 'layer.patch', pageId: page.id, layerId, patch });
  }
  const canvas = (
    <main className="editor-canvas" data-timeline-host="true">
      <div className="timeline-host">
        <div className="page-stage">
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
            elapsed={time}
            onSelect={onSelectLayer}
            onMove={moveLayer}
          />
          <div className="canvas-hint">
            播放头 {time.toFixed(2)} 秒 · 拖动图层定位 · 空格播放 · 下方时间线控制片段与关键帧
          </div>
        </div>
      </div>
      {tw.detached && <div ref={setCompactHost} />}
    </main>
  );
  const timeline = (
    <PageTimeline
      project={project}
      page={page}
      selectedLayerId={selectedLayerId}
      selectedTrackId={selectedTrackId}
      time={time}
      onTime={onTime}
      onSelectTrack={onSelectTrack}
      onSelectLayer={onSelectLayer}
      onCommand={onCommand}
      missing={missing}
      onPlay={onPlay}
      onStop={onStop}
      onOpenEffects={openEffectsPanel}
    />
  );
  return (
    <TimelineWindowContext.Provider value={{ ...tw, compactHost }}>
      <PageFrame
        detachedTimeline={tw.detached}
        layout={workspace.layout}
        patch={workspace.patch}
        renderModule={renderPanel}
        onModuleDrop={dropModule}
        onPlace={placeModule}
        regions={{
          left: group('left'),
          top: canvas,
          bottom: tw.host ? <div className="timeline-module-slot" ref={tw.setSlot} /> : timeline,
          right: group('right'),
        }}
      />
      {tw.host &&
        (tw.detached || !workspace.layout.bottomCollapsed) &&
        createPortal(timeline, tw.host)}
    </TimelineWindowContext.Provider>
  );
}
