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
import type { AnimatableProperty } from '../core/effects';
import { AssetsPanel } from './AssetsPanel';
import { LayersPanel } from './LayersPanel';
import { AudioEffectsPanel } from './AudioEffectsPanel';
import { AudioMixerPanel } from './AudioMixerPanel';
import { EffectControlsPanel } from './EffectControlsPanel';
import { PageCanvas } from './PageCanvas';
import { PageInspector } from './PageInspector';
import { PageTimeline } from './PageTimeline';
import { PageToolsPanel } from './PageToolsPanel';
import type { PageTool } from './page-tools';
import type { PageTextWritingMode } from '../core/text-style';
import { runShortcutSteps } from './shortcut-routing';
import { usePagePlayback } from './usePagePlayback';

/** Page editing workspace: library, canvas, property inspector and in-page timeline. */
export function PageWorkspace({
  project,
  page,
  layer,
  selectedLayerId,
  selectedLayerIds,
  selectedTrackId,
  time,
  onTime,
  onSelectTrack,
  workspace,
  missing,
  onSelectLayer,
  onSelectLayers,
  onAddText,
  onAddLayer,
  onImport,
  onImportFolder,
  onCleanupAssets,
  onSendToStudio,
  onOpenExternal,
  onJumpPage,
  playingId,
  onToggle,
  onPlay,
  onStop,
  onCommand,
  importBusy,
  importHint,
  importPercent,
  onGlobalKey,
  navigationToken = 0,
}: {
  project: Project;
  page: Page;
  layer: Layer | undefined;
  selectedLayerId: string;
  /**
   * Shared page multi-selection; the active layer is its last valid entry.
   * Omitted by direct single-selection mounts (tests, embedded editors).
   */
  selectedLayerIds?: string[];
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
  onSelectLayers?: (layerIds: string[], activeId: string) => void;
  onAddText?: () => void;
  onAddLayer: (kind: 'text' | 'image', assetId?: string) => void;
  onImport: (targetBinId?: string | null) => void;
  onImportFolder: (targetBinId?: string | null) => void;
  playingId: string | null;
  onToggle: (id: string) => void;
  onJumpPage: (id: string) => void;
  onCleanupAssets?: () => void;
  /** 素材库图片入口：送入素材处理 / 外部程序编辑（与素材处理工作区共用）。 */
  onSendToStudio?: (assetId: string) => void;
  onOpenExternal?: (assetId: string) => void;
  onPlay: (assetId: string) => void;
  onStop: () => void;
  onCommand: (command: Command) => void | Promise<unknown>;
  /** Optional shared import lock/progress, wired by App when available. */
  importBusy?: boolean;
  importHint?: string;
  importPercent?: number | null;
  onGlobalKey?: (event: KeyboardEvent) => void;
  navigationToken?: number;
}) {
  const [audioId, setAudioId] = useState('');
  // Cross-panel jump: the layer-list ⚡ badge asks 「效果控件」 to reveal and
  // focus the row for that property instead of making the author hunt for it.
  const [effectFocus, setEffectFocus] = useState<{
    property: AnimatableProperty;
    epoch: number;
  }>();
  // Session-only tool state: never written to the project, layout, undo stack or dirty flag.
  const [activeTool, setActiveTool] = useState<PageTool>('select');
  // T remembers the last horizontal/vertical corner-menu choice for this
  // session; it is never persisted into the project or the layout.
  const [textOrientation, setTextOrientation] = useState<PageTextWritingMode>('horizontal');
  const audioClip = page.audioClips.find((c) => c.id === audioId);
  const audioTrack = page.audioTracks.find((t) => t.id === audioClip?.trackId);
  const tw = useTimelineWindow();
  useEffect(() => {
    const child = tw.popupDocument?.defaultView;
    if (!child || !onGlobalKey) return;
    child.addEventListener('keydown', onGlobalKey);
    return () => child.removeEventListener('keydown', onGlobalKey);
  }, [tw.popupDocument, onGlobalKey]);
  const playback = usePagePlayback({
    project,
    page,
    time,
    onTime,
    extraDocument: tw.popupDocument,
    navigationToken,
  });
  useEffect(() => {
    if (playback.playing) onStop();
  }, [playback.playing, onStop]);
  useEffect(() => onStop, [page.id, onStop]);
  // A page switch drops any unfinished tool gesture and returns to the safe V tool.
  useEffect(() => {
    setActiveTool('select');
  }, [page.id]);
  const pivotEligibleRef = useRef(false);
  const activeLayerTrack = layer
    ? page.objectTracks.find((track) => track.id === layer.trackId)
    : undefined;
  const activeLayerEnd =
    layer?.duration === null || layer?.duration === undefined
      ? Number.POSITIVE_INFINITY
      : layer.appearAt + layer.duration;
  pivotEligibleRef.current = Boolean(
    layer &&
    layer.enabled !== false &&
    layer.visible !== false &&
    layer.locked !== true &&
    (activeLayerTrack ? activeLayerTrack.visible !== false : true) &&
    activeLayerTrack?.locked !== true &&
    time >= layer.appearAt &&
    time < activeLayerEnd,
  );
  // Page-domain tool keys are routed once per focused window. Panel-local React
  // handlers still run first (canvas hand/pivot, timeline marker), so a shared
  // key stays focus-specific exactly as D-102 requires.
  useEffect(() => {
    const onPageToolKey = (event: KeyboardEvent) => {
      runShortcutSteps(event, [
        {
          id: 'page.tool.select',
          run: () => {
            setActiveTool('select');
            return true;
          },
        },
        {
          id: 'page.tool.track-select',
          run: () => {
            setActiveTool('track-select');
            return true;
          },
        },
        {
          id: 'page.tool.track-select-current',
          run: () => {
            setActiveTool('track-select-current');
            return true;
          },
        },
        {
          id: 'page.tool.razor',
          run: () => {
            setActiveTool('razor');
            return true;
          },
        },
        {
          id: 'page.tool.slip',
          run: () => {
            setActiveTool('slip');
            return true;
          },
        },
        {
          id: 'page.tool.crop',
          run: () => {
            setActiveTool('crop');
            return true;
          },
        },
        {
          id: 'page.tool.zoom',
          run: () => {
            setActiveTool('zoom');
            return true;
          },
        },
        {
          id: 'page.tool.text',
          run: () => {
            setActiveTool('text');
            return true;
          },
        },
        {
          id: 'page.tool.pen',
          run: () => {
            setActiveTool('pen');
            return true;
          },
        },
        {
          id: 'page.tool.path-shape',
          run: () => {
            setActiveTool('path-shape');
            return true;
          },
        },
        {
          id: 'canvas.hand',
          run: () => {
            if (!event.repeat) setActiveTool((current) => (current === 'hand' ? 'select' : 'hand'));
            return true;
          },
        },
        {
          id: 'canvas.pivot',
          run: () => {
            if (!pivotEligibleRef.current) return false;
            if (!event.repeat)
              setActiveTool((current) => (current === 'pivot' ? 'select' : 'pivot'));
            return true;
          },
        },
      ]);
    };
    window.addEventListener('keydown', onPageToolKey);
    const child = tw.popupDocument?.defaultView;
    child?.addEventListener('keydown', onPageToolKey);
    return () => {
      window.removeEventListener('keydown', onPageToolKey);
      child?.removeEventListener('keydown', onPageToolKey);
    };
  }, [tw.popupDocument]);
  const previousLayer = useRef(selectedLayerId);
  useEffect(() => {
    // Selecting a layer reveals 「图层」 (which now owns the basic properties); clearing the
    // selection returns to 「页面与转场」. A panel the user truly hid stays hidden.
    if (previousLayer.current !== selectedLayerId)
      workspace.selectPanel(selectedLayerId ? 'layers' : 'page');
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
    if (id === 'layers')
      return (
        <LayersPanel
          {...{
            project,
            page,
            layer,
            selectedLayerId,
            ...(selectedLayerIds ? { selectedLayerIds } : {}),
            missing,
            onSelectLayer,
            onSelectLayers,
            onCommand,
            time,
            onAddText,
            onOpenEffect: openEffectsPanel,
            importBusy,
            importHint,
            importPercent,
          }}
        />
      );
    if (id === 'assets')
      return (
        <AssetsPanel
          {...{
            project,
            missing,
            onCommand,
            onJumpPage,
            onImport,
            onImportFolder,
            onCleanupAssets,
            importBusy,
            importHint,
            importPercent,
            playingId,
            onToggle,
            onSendToStudio,
            onOpenExternal,
          }}
          onAddImage={(id) => onAddLayer('image', id)}
          onAddAudio={(assetId) =>
            onCommand({
              type: 'audio.add',
              pageId: page.id,
              assetId,
              at: time,
              trackId: page.audioTracks.find((t) => t.id === selectedTrackId)?.id,
            })
          }
        />
      );
    if (id === 'effects') {
      if (audioClip && audioTrack && !selectedLayerId)
        return (
          <AudioEffectsPanel
            clip={audioClip}
            track={audioTrack}
            name={project.assets.find((a) => a.id === audioClip.assetId)?.name ?? '缺失音频'}
            time={time}
            seek={playback.seek}
            patch={(patch) =>
              onCommand({ type: 'audio.patch', pageId: page.id, clipId: audioClip.id, patch })
            }
            remove={() =>
              onCommand({ type: 'audio.delete', pageId: page.id, clipId: audioClip.id })
            }
            play={onPlay}
            stop={onStop}
          />
        );
      return (
        <EffectControlsPanel
          project={project}
          page={page}
          layer={layer}
          missing={missing}
          time={time}
          onTime={onTime}
          onCommand={onCommand}
          selectedCount={selectedLayerIds?.length ?? (selectedLayerId ? 1 : 0)}
          focusProperty={effectFocus?.property}
          focusEpoch={effectFocus?.epoch ?? 0}
        />
      );
    }
    if (id === 'page')
      return (
        <PageInspector
          key={page.id}
          project={project}
          page={page}
          missing={missing}
          onCommand={onCommand}
        />
      );
    if (id === 'tools')
      return (
        <PageToolsPanel
          activeTool={activeTool}
          textOrientation={textOrientation}
          onTextOrientationChange={setTextOrientation}
          onToolChange={setActiveTool}
        />
      );
    if (id === 'mixer')
      return (
        <AudioMixerPanel project={project} page={page} playback={playback} onCommand={onCommand} />
      );
    // Unknown ids render nothing: the inspector must never stand in for a missing module.
    return null;
  }
  function openEffectsPanel(property?: AnimatableProperty) {
    if (property) setEffectFocus((current) => ({ property, epoch: (current?.epoch ?? 0) + 1 }));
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
    else dropModule(id, { kind: 'group', side });
  }
  function dropModule(id: string, target: ModuleDropTarget) {
    const next =
      target.kind === 'leaf'
        ? movePanelToLeaf(workspace.layout, 'page', target.region, target.leafId, id)
        : movePanelToSide(workspace.layout, 'page', id, target.side);
    // A full normalized layout omits empty trees and open regions. The patch must also clear
    // those fields when a move removes the tools strip or opens a collapsed bottom group.
    workspace.patch({
      ...next,
      regionTrees: next.regionTrees,
      bottomCollapsed: next.bottomCollapsed,
    });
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
  const canvas = (
    <PageCanvas
      project={project}
      page={page}
      selectedLayerId={selectedLayerId}
      selectedLayerIds={selectedLayerIds}
      missing={missing}
      playback={playback}
      detachedTimeline={tw.detached}
      onDockTimeline={tw.dock}
      onSelectLayer={onSelectLayer}
      onSelectLayers={onSelectLayers}
      onCommand={onCommand}
      activeTool={activeTool}
      onToolChange={setActiveTool}
      textOrientation={textOrientation}
    />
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
      onSelectAudioClip={setAudioId}
      onOpenEffects={openEffectsPanel}
      playback={playback}
      activeTool={activeTool}
    />
  );
  return (
    <TimelineWindowContext.Provider value={tw}>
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
