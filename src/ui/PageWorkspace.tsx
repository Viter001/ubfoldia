import { useEffect, useRef, useState } from 'react';
import { WorkspacePanelGroup } from './WorkspacePanelGroup';
import { PageFrame } from './PageHFrame';
import type { useWorkspaceLayout } from './useWorkspaceLayout';
import type { Command, Layer, Page, Project } from '../core/project';
import { sampleMotion, setMotionTranslationAt } from '../core/timeline';
import { AssetLibrary } from './AssetLibrary';
import { PageInspector } from './PageInspector';
import { PageTimeline } from './PageTimeline';
import { Scene } from './Scene';

/** Page editing workspace: library, canvas, property inspector and in-page timeline. */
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
  importBusy,
  importHint,
  importPercent,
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
  /** Optional shared import lock/progress, wired by App when available. */
  importBusy?: boolean;
  importHint?: string;
  importPercent?: number | null;
}) {
  const previousLayer = useRef(selectedLayerId);
  const [timelineTime, setTimelineTime] = useState<number | null>(null);
  useEffect(() => {
    setTimelineTime(null);
  }, [page.id]);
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
        importBusy={importBusy}
        importHint={importHint}
        importPercent={importPercent}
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
  const previewing = timelineTime !== null;
  function moveLayer(layerId: string, patch: Partial<Layer>) {
    const target = page.layers.find((item) => item.id === layerId);
    const motion = target?.motion;
    // With position keyframes enabled, a paused canvas edit writes the current
    // position keyframe. Without them, the drag changes the layer's default
    // position, matching an enabled effect with a static property.
    if (previewing && timelineTime !== null && target && motion && motion.translate.length) {
      const elapsed = timelineTime - target.appearAt;
      const sample = sampleMotion(motion, elapsed);
      const x = sample.x + (patch.x ?? target.x) - target.x;
      const y = sample.y + (patch.y ?? target.y) - target.y;
      onCommand({
        type: 'layer.patch',
        pageId: page.id,
        layerId,
        patch: { motion: setMotionTranslationAt(motion, elapsed - motion.delay, x, y) },
      });
      return;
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
            elapsed={previewing ? timelineTime : undefined}
            onSelect={onSelectLayer}
            onMove={moveLayer}
          />
          <div className="canvas-hint">
            {previewing
              ? '预览中 · 可直接拖动图层 · 拖动播放头或按空格播放 · Esc 返回编辑'
              : '拖动图层定位 · 右下角调整尺寸 · 下方时间线控制出现、裁剪与关键帧'}
          </div>
        </div>
      </div>
    </main>
  );
  const timeline = (
    <PageTimeline
      project={project}
      page={page}
      selectedLayerId={selectedLayerId}
      time={timelineTime ?? 0}
      previewing={previewing}
      onPreviewTime={setTimelineTime}
      onSelectLayer={onSelectLayer}
      onCommand={onCommand}
      missing={missing}
      onPlay={onPlay}
      onStop={onStop}
    />
  );
  return (
    <PageFrame
      layout={workspace.layout}
      patch={workspace.patch}
      regions={{
        left: group('left'),
        top: canvas,
        bottom: timeline,
        right: group('right'),
      }}
    />
  );
}
