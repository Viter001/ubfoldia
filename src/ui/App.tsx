import { WorkspaceControls } from './WorkspaceControls';
import { WorkspacePanelGroup } from './WorkspacePanelGroup';
import { WorkspaceFrame } from './WorkspaceFrame';
import { useWorkspaceLayout } from './useWorkspaceLayout';
import { layoutHostsModule } from './workspaceLayout';
import React, {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Command, Project } from '../core/project';
import { Player } from './Scene';
import { LeaveDialog } from './LeaveDialog';
import { RecentProjects } from './RecentProjects';
import { WindowTitleBar } from './WindowTitleBar';
import { CommandRibbon } from './CommandRibbon';
import { ImportProgress } from './ImportProgress';
import { ImportController, importProgressLabel, importProgressPercent } from './import-flow';
import { AudioFlow, AudioFlowInspector } from './AudioFlow';
import { FlowWorkspace, type FlowInstance } from './FlowWorkspace';
import { FlowInspector, type BatchPageDraft } from './FlowInspector';
import { PageWorkspace } from './PageWorkspace';
import { resolvePageFlowArrival, type PageFlowArrival } from './PageFlowNav';
import { InteractionWorkspace, type InteractionTool } from './InteractionWorkspace';
import './interaction-workspace.css';
import { AssetsPanel } from './AssetsPanel';
import { NewProjectDialog } from './NewProjectDialog';
import { DeletePageDialog } from './DeletePageDialog';
import { CleanupAssetsDialog } from './CleanupAssetsDialog';
import { WorkExportDialog } from './WorkExportDialog';
import { initialInteraction, interactionReducer } from './interaction';
import { useStudioSession } from './useStudioSession';
import { StudioWorkspace, type StudioWorkspaceHandle } from './StudioWorkspace';
import { StudioFrame } from './StudioFrame';
import './studio-integration.css';
import './timeline-audio.css';
import { useLeaveDialog } from './useLeaveDialog';
import { useAudition } from './useAudition';
import { useFlowView } from './flow-view';
import { hasWorkbenchModal } from './shortcut-routing';
import { globalKeyIntent } from './leave';
import type { CleanupAssetsPreview, NewProjectInput } from './api';
import { applyTheme, loadTheme, themeById, type ThemeId } from './themes';

export function App() {
  const { state, error, message, setError, setMessage, clearBanner, invoke } = useStudioSession();
  // One controller spans both import entries and both workspaces, so the lock
  // and the visible progress cannot drift apart.
  const [importController] = useState(() => new ImportController());
  const importView = useSyncExternalStore(
    importController.subscribe,
    importController.getSnapshot,
    importController.getSnapshot,
  );
  const [interaction, dispatch] = useReducer(interactionReducer, initialInteraction);
  const [interactionTool, setInteractionTool] = useState<InteractionTool>();
  const [theme, setTheme] = useState<ThemeId>(() => loadTheme());
  const {
    mode,
    pageId,
    selectedPageIds,
    layerId,
    selectedLayerIds,
    edgeId,
    commandGroup,
    viewportEpoch,
  } = interaction;
  const workspace = useWorkspaceLayout(mode === 'interaction' ? 'page' : mode);
  const restoredWorkspace = useRef(false);
  const pendingAssets = useRef(false);
  const project = state.project;
  const page = project?.pages.find((candidate) => candidate.id === pageId);
  const selectedPages =
    project?.pages.filter((candidate) => selectedPageIds.includes(candidate.id)) ?? [];
  const [audioView, setAudioView] = useState(false);
  const [cueId, setCueId] = useState('');
  const [cueFocusEpoch, setCueFocusEpoch] = useState(0);
  const [audioPages, setAudioPages] = useState<string[]>([]);
  useEffect(() => {
    setAudioView(false);
    setCueId('');
    setAudioPages([]);
  }, [project?.id, state.root]);
  useEffect(() => {
    const validPages = new Set(project?.pages.map((item) => item.id));
    setAudioPages((ids) =>
      ids.every((id) => validPages.has(id)) ? ids : ids.filter((id) => validPages.has(id)),
    );
  }, [project?.pages]);
  useEffect(() => {
    setCueId((id) => (project?.audioCues.some((cue) => cue.id === id) ? id : ''));
  }, [project?.audioCues]);
  useEffect(() => {
    function focus(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      setCueId(id);
      setCueFocusEpoch((epoch) => epoch + 1);
      setAudioView(true);
      dispatch({ type: 'mode', mode: 'flow' });
    }
    window.addEventListener('studio:focus-audio-cue', focus);
    return () => window.removeEventListener('studio:focus-audio-cue', focus);
  }, []);
  const [batchDraft, setBatchDraft] = useState<BatchPageDraft>();
  const batchSelection = selectedPages.map((item) => item.id).join(',');
  useEffect(() => {
    setBatchDraft(undefined);
  }, [project?.id, viewportEpoch, batchSelection]);
  const layer = page?.layers.find((candidate) => candidate.id === layerId);
  const edgePage = project?.pages.find((candidate) =>
    candidate.exits.some((exit) => exit.id === edgeId),
  );
  const edge = edgePage?.exits.find((exit) => exit.id === edgeId);
  const [preview, setPreview] = useState<{ snapshot: Project; startId: string } | null>(null);
  // The playhead and selected track are shared by the canvas, timeline and
  // ribbon insertion commands; both reset when the page identity changes.
  const [playhead, setPlayhead] = useState(0);
  const [selectedTrackId, setSelectedTrackId] = useState('');
  // Session-only page-flow route; it is never written to the project or undo stack.
  const [pageArrival, setPageArrival] = useState<PageFlowArrival | null>(null);
  const [pageNavToken, setPageNavToken] = useState(0);
  useEffect(() => {
    setPlayhead(0);
    setSelectedTrackId('');
  }, [pageId, project?.id]);
  useEffect(() => {
    if (mode !== 'page') setPageArrival(null);
  }, [mode]);
  useEffect(() => {
    setPageArrival(null);
  }, [project?.id, state.root]);
  useEffect(() => {
    setPageArrival((current) =>
      current && project && page && resolvePageFlowArrival(project, page.id, current)
        ? current
        : null,
    );
  }, [project, page]);
  const [newDialog, setNewDialog] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<CleanupAssetsPreview | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const flowRef = useRef<FlowInstance | null>(null);
  // 处理稿独立于工程 CommandService：引用常驻的 StudioWorkspace，模式切换不卸载也不丢草稿。
  const studioRef = useRef<StudioWorkspaceHandle | null>(null);
  const [studioSession, setStudioSession] = useState(0);
  const replaceSession = useCallback((opened: Project) => {
    // Discard applies even if a successful open reuses the path and project id.
    setStudioSession((value) => value + 1);
    setCleanupPreview(null);
    dispatch({ type: 'replace', project: opened });
  }, []);
  const previewCleanup = async () => {
    const studioAssetIds = studioRef.current?.referencedAssets();
    if (!studioAssetIds) return setError('无法读取处理稿引用，已取消清理');
    const result = await invoke('cleanup-assets-preview', { studioAssetIds });
    if (result) setCleanupPreview(result);
  };
  const [studioStatus, setStudioStatus] = useState({
    dirty: false,
    canUndo: false,
    canRedo: false,
  });
  // Owned above the conditionally rendered canvas so pan/zoom and the one-shot
  // fit survive page-workspace and preview round trips.
  const flowView = useFlowView(project, viewportEpoch, mode === 'flow' && !preview);
  const audition = useAudition(project, setError);
  const stopAudition = audition.stop;
  const { leave, answer } = useLeaveDialog(setError);

  // 工程身份变化时处理稿也会重挂载；先清掉旧的脏状态，避免误报离开确认。
  useEffect(() => {
    setStudioStatus({ dirty: false, canUndo: false, canRedo: false });
  }, [project?.id, studioSession]);

  useEffect(
    () => () => {
      window.studio.reportStudioDirty?.(false);
    },
    [],
  );
  // 离开确认的「保存」分支由主进程回调：先原子保存当前处理稿，再存工程。
  useEffect(() => {
    if (!window.studio.registerStudioSaver) return;
    return window.studio.registerStudioSaver(async () => {
      const handle = studioRef.current;
      if (!handle) return null;
      return (await handle.save()) ? null : '处理稿保存失败，请重试。';
    });
  }, []);

  const saveAll = useCallback(async () => {
    if (!project) return;
    if ((mode === 'studio' || studioStatus.dirty) && studioRef.current) {
      if (!(await studioRef.current.save())) return;
    }
    if (mode !== 'studio' || state.dirty) await invoke('save');
  }, [project, mode, studioStatus.dirty, state.dirty, invoke]);
  const undo = useCallback(() => {
    if (mode === 'studio') studioRef.current?.undo();
    else void invoke('undo');
  }, [mode, invoke]);
  const redo = useCallback(() => {
    if (mode === 'studio') studioRef.current?.redo();
    else void invoke('redo');
  }, [mode, invoke]);
  const showStudio = useCallback(() => {
    stopAudition();
    dispatch({ type: 'mode', mode: 'studio' });
  }, [stopAudition]);
  const sendToStudio = useCallback(
    (assetId: string) => {
      stopAudition();
      dispatch({ type: 'mode', mode: 'studio' });
      studioRef.current?.sendImage(assetId);
    },
    [stopAudition],
  );
  const openExternalAsset = useCallback(
    (assetId: string) => {
      void invoke('studio-open-external', { assetId });
    },
    [invoke],
  );

  useEffect(
    () => window.studio.onImportProgress((progress) => importController.progress(progress)),
    [importController],
  );

  useEffect(() => {
    applyTheme(theme);
    const native = themeById(theme).native;
    window.studio?.setTitleBarTheme({
      backgroundColor: native.background,
      overlayColor: native.overlay,
      symbolColor: native.symbol,
    });
  }, [theme]);

  useEffect(() => {
    dispatch({ type: 'sync', project });
  }, [project]);

  useEffect(() => {
    if (!project || restoredWorkspace.current) return;
    restoredWorkspace.current = true;
    if (workspace.initialMode === 'page' && project.pages.length) {
      dispatch({ type: 'edit-page', pageId: project.startPageId ?? project.pages[0].id });
    } else if (workspace.initialMode === 'studio') dispatch({ type: 'mode', mode: 'studio' });
  }, [project]);
  useEffect(() => {
    if (
      mode !== 'interaction' &&
      project &&
      interaction.projectId === project.id &&
      restoredWorkspace.current
    )
      workspace.rememberMode(mode);
    if (mode === 'page' && pendingAssets.current) {
      pendingAssets.current = false;
      revealAssets();
    }
  }, [mode, interaction.projectId]);

  // A successful session replacement resets the flow framing; cancelling or
  // failing a switch never bumps the epoch, so the current view is kept.
  useEffect(() => {
    if (flowView.resetEpoch === 0) return;
    flowRef.current?.setViewport({ ...flowView.view.viewport });
  }, [flowView.resetEpoch]);

  const activeField = useRef<HTMLElement | null>(null);
  const blurringField = useRef<HTMLElement | null>(null);
  const edits = useRef(new Map<HTMLElement, Promise<string | null>>());
  useEffect(
    () =>
      window.studio.registerEditors(
        () => {
          const field = activeField.current;
          if (field?.ownerDocument.activeElement === field) field?.blur();
        },
        async () => {
          for (const [field, response] of edits.current) {
            const error = await response;
            if (error && field.isConnected) {
              field.focus();
              return error;
            }
            if (edits.current.get(field) === response) edits.current.delete(field);
          }
          return null;
        },
      ),
    [],
  );
  const command = useCallback(
    (next: Command) => {
      const result = invoke('command', next);
      const field = blurringField.current;
      if (field) {
        const label = field.closest('label')?.querySelector('span')?.textContent || '当前字段';
        const response = result.then((state) =>
          state ? null : label + '提交失败，请修正后再保存',
        );
        edits.current.set(field, response);
        void response.then((error) => {
          if (!error && edits.current.get(field) === response) edits.current.delete(field);
        });
      }
      return result;
    },
    [invoke],
  );
  // Every non-navigator page entry drops the previous flow route.
  const edit = useCallback((id: string) => {
    setPageArrival(null);
    dispatch({ type: 'edit-page', pageId: id });
  }, []);
  // PageFlowNav jumps stay inside the page workspace: stop audition/playback,
  // zero the playhead and record only an in-memory arrival (no CommandService).
  const navigatePage = useCallback(
    (id: string, arrival: PageFlowArrival | null) => {
      stopAudition();
      setPlayhead(0);
      setPageArrival(arrival);
      setPageNavToken((current) => current + 1);
      dispatch({ type: 'edit-page', pageId: id });
    },
    [stopAudition],
  );
  const showFlow = useCallback(() => {
    stopAudition();
    dispatch({ type: 'mode', mode: 'flow' });
  }, [stopAudition]);

  const openNew = useCallback(() => {
    setError('');
    setNewDialog(true);
  }, [setError]);
  // Both file entry points are shared with the keyboard route so Ctrl+O runs the
  // same leave-confirmation flow as the 文件 menu.
  const openProject = useCallback(async () => {
    stopAudition();
    const result = await invoke('open');
    if (result?.project) replaceSession(result.project);
  }, [stopAudition, invoke, replaceSession]);
  async function openRecent(path: string) {
    audition.stop();
    setError('');
    setMessage('');
    const response = await window.studio.invoke('recent-open', path);
    if (!response.ok) throw Error(response.error || '无法打开最近工程');
    if (!response.value?.project) return false;
    if (response.value.recentWarning) setMessage(response.value.recentWarning);
    replaceSession(response.value.project);
    return true;
  }
  async function createProject(input: NewProjectInput) {
    audition.stop();
    const result = await invoke('new', input);
    if (!result?.project) return false;
    replaceSession(result.project);
    return true;
  }
  async function addPage() {
    if (!project) return;
    const before = new Set(project.pages.map((item) => item.id));
    const result = await invoke('command', {
      type: 'page.add',
      name: `页面 ${project.pages.length + 1}`,
    });
    const created = result?.project?.pages.find((item) => !before.has(item.id));
    if (created) dispatch({ type: 'select-page', pageId: created.id });
  }
  async function addLayer(kind: 'text' | 'image', assetId?: string) {
    if (!page) return;
    const ids = new Set(page.layers.map((item) => item.id));
    const preferredTrack =
      selectedTrackId || page.layers.find((item) => item.id === layerId)?.trackId || undefined;
    const result = await invoke('command', {
      type: 'layer.add',
      pageId: page.id,
      kind,
      assetId,
      at: playhead,
      trackId: preferredTrack,
    });
    const created = result?.project?.pages
      .find((item) => item.id === page.id)
      ?.layers.find((item) => !ids.has(item.id));
    if (created) {
      dispatch({ type: 'select-layer', layerId: created.id });
      setSelectedTrackId(created.trackId);
    }
  }
  function addText() {
    if (!page) return;
    dispatch({ type: 'mode', mode: 'page' });
    void addLayer('text');
  }
  function revealAssets() {
    if (mode !== 'page') {
      pendingAssets.current = true;
      return;
    }
    if (layoutHostsModule(workspace.layout, 'assets')) {
      workspace.selectPanel('assets');
      if (workspace.layout.leftPanels.includes('assets') && workspace.layout.leftCollapsed) {
        workspace.patch({ leftCollapsed: false });
      } else if (
        workspace.layout.rightPanels.includes('assets') &&
        workspace.layout.rightCollapsed
      ) {
        workspace.patch({ rightCollapsed: false });
      }
      return;
    }
    workspace.placePanel('assets', 'left');
  }
  function addImage() {
    if (!page) return;
    revealAssets();
    dispatch({ type: 'mode', mode: 'page' });
  }
  async function importAssets(targetBinId: string | null = null, reveal = true) {
    // Take the lock before opening the picker: a second click must not queue
    // another native dialog while the first import is still running.
    if (!importController.begin('files')) return;
    try {
      const result = await invoke('import', { targetBinId });
      if (result?.results) {
        const failures = result.results.filter((item) => !item.ok);
        setMessage(
          `导入成功 ${result.results.length - failures.length} 个${failures.length ? '；失败 ' + failures.map((item) => item.path + '：' + item.error).join('；') : ''}`,
        );
        if (reveal) revealAssets();
      }
    } finally {
      // Cancel, failure and success all release the shared lock.
      importController.settle();
    }
  }
  async function importAssetFolder(targetBinId: string | null = null, reveal = true) {
    if (!importController.begin('folder')) return;
    try {
      const result = await invoke('import-folder', { targetBinId });
      if (!result) return;
      const failures = result.results.filter((item) => !item.ok);
      const succeeded = result.results.length - failures.length;
      setMessage(
        `文件夹导入成功 ${succeeded} 个${failures.length ? '；失败 ' + failures.map((item) => (item.relativePath || item.path) + '：' + item.error).join('；') : ''}${result.skipped ? `；跳过 ${result.skipped} 个不支持或隐藏项` : ''}`,
      );
      if (reveal) revealAssets();
    } finally {
      importController.settle();
    }
  }
  async function start(id: string | null) {
    if (!project || !id) return;
    audition.stop();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const latest = await invoke('state');
    if (latest?.project?.pages.some((candidate) => candidate.id === id))
      setPreview({ snapshot: structuredClone(latest.project), startId: id });
  }

  const key = useCallback(
    (e: KeyboardEvent) => {
      const owner = (e.target as Node | null)?.ownerDocument ?? document;
      if (!preview && hasWorkbenchModal(owner)) return;
      const intent = globalKeyIntent(e, { preview: !!preview, leaveOpen: !!leave });
      if (intent === 'ignore') return;
      if (!project && (intent === 'save' || intent === 'undo' || intent === 'redo')) return;
      e.preventDefault();
      if (intent === 'exit-preview') setPreview(null);
      else if (intent === 'new') openNew();
      else if (intent === 'open') void openProject();
      else if (intent === 'save') void saveAll();
      else if (intent === 'undo') undo();
      else if (intent === 'redo') redo();
    },
    [leave, preview, project, saveAll, undo, redo, openNew, openProject],
  );
  useEffect(() => {
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [key]);

  const workspaceControls = mode !== 'interaction' && (
    <WorkspaceControls
      workspace={workspace}
      canEdit={!!project?.pages.length}
      onMode={(next) => {
        audition.stop();
        if (next === 'page' && !page && project?.pages.length)
          dispatch({ type: 'edit-page', pageId: project.startPageId ?? project.pages[0].id });
        else dispatch({ type: 'mode', mode: next });
      }}
    />
  );
  const audioFlowProps = project && {
    project,
    cueId,
    cueFocusEpoch,
    pages: audioPages,
    selectCue: setCueId,
    selectPages: (ids: string[]) => {
      setAudioPages(ids);
      dispatch({ type: 'select-pages', pageIds: ids });
    },
    command,
    audition: audition.toggle,
    playingId: audition.playingId,
  };
  const flowGroup = (side: 'left' | 'right') => (
    <WorkspacePanelGroup
      mode="flow"
      pageTitle={audioView ? '音频编排' : undefined}
      side={side}
      panels={workspace.layout[side === 'left' ? 'leftPanels' : 'rightPanels']}
      active={workspace.layout[side === 'left' ? 'leftTab' : 'rightTab']}
      onSelect={workspace.selectPanel}
      layout={workspace.layout}
      onPlace={workspace.placePanel}
      onCollapse={(collapsed) =>
        workspace.patch({ [side === 'left' ? 'leftCollapsed' : 'rightCollapsed']: collapsed })
      }
      renderPanel={(id) =>
        audioView && id === 'page' && audioFlowProps ? (
          <AudioFlowInspector {...audioFlowProps} />
        ) : project ? (
          <FlowInspector
            tab={id}
            batchDraft={batchDraft}
            onBatchDraftChange={setBatchDraft}
            project={project}
            page={page ?? null}
            selectedPages={selectedPages}
            hasEdge={!!edge}
            selectedEdgeId={edgeId}
            approvedRoots={state.approvedRoots}
            onCommand={command}
            onEditPage={edit}
            onDeletePage={() => setDeleting(true)}
            onSelectAll={() =>
              dispatch({ type: 'select-pages', pageIds: project.pages.map((item) => item.id) })
            }
            onClearSelection={() => dispatch({ type: 'clear-selection' })}
            onApprove={() => void invoke('approve')}
          />
        ) : null
      }
    />
  );

  const leaveDialog = leave ? (
    <LeaveDialog
      key={leave.prompt.id}
      prompt={leave.prompt}
      busy={leave.busy}
      error={leave.error}
      onSave={() => answer('save')}
      onDiscard={() => answer('discard')}
      onCancel={() => answer('cancel')}
    />
  ) : null;

  return (
    <div
      className={preview ? 'app player-shell' : 'app'}
      onFocusCapture={(event) => {
        activeField.current = event.target;
      }}
      onBlurCapture={(event) => {
        const field = event.target;
        if (!field.matches('input, textarea, select, [contenteditable="true"]')) return;
        blurringField.current = field;
        edits.current.delete(field);
      }}
      onBlur={() => {
        blurringField.current = null;
      }}
    >
      <WindowTitleBar projectName={project?.name} dirty={state.dirty || studioStatus.dirty} />
      {preview && (
        <>
          <Player
            snapshot={preview.snapshot}
            startId={preview.startId}
            currentRevision={project?.revision ?? 0}
            missing={state.missing}
            onClose={() => setPreview(null)}
          />
          {error && <div className="toast error">{error}</div>}
        </>
      )}
      {!preview && (error || message) && (
        <div role="status" className={`banner ${error ? 'error' : ''}`}>
          <span>{error || message}</span>
          <button onClick={clearBanner}>关闭</button>
        </div>
      )}
      {!project ? (
        <main className="welcome">
          <span className="eyebrow">从一页开始，让故事有自己的方向</span>
          <h1>把想象，连成故事。</h1>
          <p>安排每一页的画面与声音，用选择连接不同的旅程。</p>
          <div className="welcome-cards">
            <article>
              <span>01 / 编排</span>
              <h2>看得见的故事路径</h2>
              <p>卡片、分支与回连，让叙事结构一目了然。</p>
            </article>
            <article>
              <span>02 / 创作</span>
              <h2>专注每一页的表达</h2>
              <p>图片、文字、声音与轻盈的动画。</p>
            </article>
            <article>
              <span>03 / 协作</span>
              <h2>与你的 Agent 一起</h2>
              <p>由你掌握编辑，外部 AI 通过工具协助。</p>
            </article>
          </div>
          <button className="primary large" onClick={openNew}>
            ＋ 创建第一个工程
          </button>
          <button className="large" onClick={openProject}>
            打开已有工程
          </button>
          <RecentProjects onOpen={openRecent} />
        </main>
      ) : (
        <>
          {!preview && (
            <CommandRibbon
              workspaceControls={workspaceControls}
              workspace={mode === 'interaction' ? undefined : workspace}
              group={commandGroup}
              theme={theme}
              onTheme={(next) => setTheme(next)}
              onGroup={(group) => dispatch({ type: 'command-group', group })}
              mode={mode}
              page={page ?? null}
              pageArrival={pageArrival}
              onNavigatePage={navigatePage}
              layer={layer ?? null}
              project={project}
              canUndo={mode === 'studio' ? studioStatus.canUndo : state.canUndo}
              canRedo={mode === 'studio' ? studioStatus.canRedo : state.canRedo}
              onCommand={command}
              onNew={openNew}
              onOpen={openProject}
              onSave={() => void saveAll()}
              onExport={() => setExportOpen(true)}
              onUndo={undo}
              onRedo={redo}
              onAddPage={addPage}
              onAddText={addText}
              onAddImage={addImage}
              onImport={() => importAssets(null, mode === 'page' || mode === 'flow')}
              onImportFolder={() => importAssetFolder(null, mode !== 'studio')}
              importBusy={importView.busy}
              onPreview={start}
              onShowFlow={showFlow}
              onShowStudio={showStudio}
              onInteractionTool={(tool) => setInteractionTool(tool)}
              onShowInteraction={() => {
                const id = page?.id ?? project.startPageId ?? project.pages[0]?.id;
                if (!id) return;
                stopAudition();
                dispatch({ type: 'design-page', pageId: id });
              }}
              onShowPage={() => {
                if (!page) return;
                stopAudition();
                dispatch({ type: 'mode', mode: 'page' });
              }}
              onNewDoc={() => studioRef.current?.newDoc()}
              onExternalEdit={() => studioRef.current?.openExternal()}
              onPublish={() => studioRef.current?.publish()}
              studioDirty={studioStatus.dirty}
              onFit={
                audioView
                  ? () => window.dispatchEvent(new Event('studio:fit-audio-flow'))
                  : flowView.requestFit
              }
              onArrange={audioView ? undefined : flowView.requestArrange}
            />
          )}
          {!preview && <ImportProgress view={importView} />}
          {!preview &&
            (mode === 'flow' ? (
              <WorkspaceFrame mode="flow" {...workspace}>
                {flowGroup('left')}
                <div className="flow-view-host">
                  <div className="flow-view-switch" aria-label="编排视图">
                    {(['流程视图', '音频视图'] as const).map((name, index) => (
                      <button
                        key={name}
                        aria-pressed={audioView === Boolean(index)}
                        onClick={() => {
                          setAudioView(Boolean(index));
                          audition.stop();
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  {audioView && audioFlowProps ? (
                    <AudioFlow {...audioFlowProps} />
                  ) : (
                    <FlowWorkspace
                      project={project}
                      selectedPageId={pageId}
                      selectedPageIds={selectedPageIds}
                      selectedEdgeId={edgeId}
                      missing={state.missing}
                      view={flowView.view}
                      flowRef={flowRef}
                      fitEpoch={flowView.fitEpoch}
                      arrangeEpoch={flowView.arrangeEpoch}
                      onSelectPage={(id, additive) =>
                        dispatch({ type: 'select-page', pageId: id, additive })
                      }
                      onSelectPages={(pageIds) => dispatch({ type: 'select-pages', pageIds })}
                      onClearSelection={() => dispatch({ type: 'clear-selection' })}
                      onEditPage={edit}
                      onSelectEdge={(id, pageId) =>
                        dispatch({ type: 'select-edge', pageId, edgeId: id })
                      }
                      onMovePages={(updates) => command({ type: 'pages.move', updates })}
                      onConnect={(source, exitId, target) =>
                        command({ type: 'exit.patch', pageId: source, exitId, target })
                      }
                      onAddPage={addPage}
                    />
                  )}
                </div>
                {flowGroup('right')}
              </WorkspaceFrame>
            ) : mode === 'interaction' ? (
              page && (
                <InteractionWorkspace
                  key={project.id}
                  project={project}
                  page={page}
                  missing={state.missing}
                  onCommand={command}
                  toolRequest={interactionTool}
                  onToolHandled={() => setInteractionTool(undefined)}
                  playingId={audition.playingId}
                  onAudition={audition.toggle}
                  onStopAudition={stopAudition}
                  onPage={(id) => {
                    stopAudition();
                    dispatch({ type: 'design-page', pageId: id });
                  }}
                />
              )
            ) : mode === 'page' ? (
              page && (
                <PageWorkspace
                  key={JSON.stringify([state.root, project.id])}
                  onJumpPage={edit}
                  playingId={audition.playingId}
                  onToggle={audition.toggle}
                  onGlobalKey={key}
                  project={project}
                  page={page}
                  layer={layer}
                  selectedLayerId={layerId}
                  selectedLayerIds={selectedLayerIds}
                  selectedTrackId={selectedTrackId}
                  time={playhead}
                  onTime={setPlayhead}
                  onSelectTrack={setSelectedTrackId}
                  workspace={workspace}
                  missing={state.missing}
                  onSelectLayer={(id) => dispatch({ type: 'select-layer', layerId: id })}
                  onSelectLayers={(ids, activeId) =>
                    dispatch({ type: 'select-layers', ids, activeId })
                  }
                  onAddText={addText}
                  onAddLayer={addLayer}
                  onImport={(bin) => importAssets(bin, false)}
                  onImportFolder={(bin) => importAssetFolder(bin, false)}
                  onSendToStudio={sendToStudio}
                  onOpenExternal={openExternalAsset}
                  onCleanupAssets={previewCleanup}
                  importBusy={importView.busy}
                  importHint={importProgressLabel(importView)}
                  importPercent={importProgressPercent(importView)}
                  onPlay={audition.play}
                  onStop={audition.stop}
                  onCommand={command}
                  navigationToken={pageNavToken}
                />
              )
            ) : null)}
          {/*
            处理稿工作区在工程打开期间常驻挂载：切去页面/流程再切回来时，
            内存中的图层、像素与专属撤销栈保持原样。
          */}
          {project && (
            <StudioFrame workspace={workspace} hidden={!!preview || mode !== 'studio'}>
              <StudioWorkspace
                key={JSON.stringify([state.root, project.id, studioSession])}
                ref={studioRef}
                project={project}
                missing={state.missing}
                active={!preview && mode === 'studio'}
                onStatus={setStudioStatus}
                onError={setError}
                renderAssets={(onAddImage) => (
                  <AssetsPanel
                    project={project}
                    missing={state.missing}
                    playingId={null}
                    onToggle={() => undefined}
                    onImport={(bin) => importAssets(bin, false)}
                    onImportFolder={(bin) => importAssetFolder(bin, false)}
                    onCleanupAssets={previewCleanup}
                    onAddImage={onAddImage}
                    onAddAudio={() => undefined}
                    onCommand={command}
                    onJumpPage={edit}
                    importBusy={importView.busy}
                    importHint={importProgressLabel(importView)}
                    importPercent={importProgressPercent(importView)}
                    context="studio"
                    onSendToStudio={sendToStudio}
                    onOpenExternal={openExternalAsset}
                  />
                )}
              />
            </StudioFrame>
          )}
          {!preview && (
            <footer className="statusbar">
              <span>{state.root}</span>
              <span>
                {state.missing.length
                  ? `⚠ ${state.missing.length} 个素材缺失 · 请替换引用`
                  : `${project.assets.length} 个素材`}
                {!project.startPageId ? ' · 尚未设置起点' : ''}
              </span>
            </footer>
          )}
        </>
      )}
      {newDialog && (
        <NewProjectDialog
          error={error}
          onClose={() => setNewDialog(false)}
          onCreate={createProject}
        />
      )}
      {deleting && page && project && (
        <DeletePageDialog
          project={project}
          page={page}
          onCancel={() => setDeleting(false)}
          onConfirm={async () => {
            await invoke('command', { type: 'page.delete', pageId: page.id });
            setDeleting(false);
          }}
        />
      )}
      {exportOpen && project && (
        <WorkExportDialog
          key={project.id}
          project={project}
          onClose={() => setExportOpen(false)}
          onLocate={(id) => {
            setExportOpen(false);
            dispatch({ type: 'edit-page', pageId: id });
          }}
        />
      )}
      {cleanupPreview && project && (
        <CleanupAssetsDialog
          preview={cleanupPreview}
          busy={cleanupBusy}
          onCancel={() => {
            if (!cleanupBusy) setCleanupPreview(null);
          }}
          onConfirm={async () => {
            setCleanupBusy(true);
            try {
              const studioAssetIds = studioRef.current?.referencedAssets();
              if (!studioAssetIds) return setError('无法读取处理稿引用，已取消清理');
              const result = await invoke('cleanup-assets', {
                confirmation: cleanupPreview.confirmation,
                studioAssetIds,
              });
              if (result) {
                setMessage(
                  `已清理 ${result.removedAssets} 个未引用素材与 ${result.removedFiles} 个磁盘文件`,
                );
              }
            } finally {
              setCleanupPreview(null);
              setCleanupBusy(false);
            }
          }}
        />
      )}
      {leaveDialog}
    </div>
  );
}
