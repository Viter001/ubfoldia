import { useEffect, useMemo, useState } from 'react';
import type {
  Command,
  DialogueStyle,
  Hotspot,
  InteractionNode,
  Page,
  PageDialogue,
  PageEntryGuard,
  PageInteractionGraph,
  Project,
  VariableDef,
  VariableType,
} from '../core/project';
import { uid } from '../core/ids';
import { dialogueStyleFor, DEFAULT_DIALOGUE_STYLE } from '../core/dialogue';
import { assetURL } from './api';
import {
  BeatInspector,
  createDialogueStyle,
  DialogueDesignOverlay,
  DialogueSettings,
  EMPTY_DIALOGUE,
  StyleInspector,
} from './DialogueDesign';
import { conditionSummary } from '../core/interaction-runtime';
import {
  CommitInput,
  ConditionFields,
  EffectsFields,
  Field,
  ValueField,
} from './InteractionFields';
import { InteractionCanvasOverlay } from './InteractionCanvasOverlay';
import { EMPTY_GRAPH, InteractionGraph } from './InteractionGraph';
import { HotspotInspector, NodeInspector } from './InteractionNodeInspector';
import { Scene } from './Scene';
import './interaction-workspace.css';

type Selection =
  | { kind: 'guard' }
  | { kind: 'exit' | 'variable' | 'style' | 'beat' | 'hotspot' | 'node'; id: string };
export type InteractionTool = 'rect' | 'polygon' | 'beat';
type CommandHandler = (command: Command) => void;

export function InteractionWorkspace({
  project,
  page,
  missing,
  onCommand,
  onPage,
  toolRequest,
  onToolHandled,
  playingId,
  onAudition,
  onStopAudition,
}: {
  project: Project;
  page: Page;
  missing?: string[];
  onCommand: CommandHandler;
  onPage: (id: string) => void;
  toolRequest?: InteractionTool;
  onToolHandled: () => void;
  playingId?: string | null;
  onAudition?: (id: string) => void;
  onStopAudition?: () => void;
}) {
  const [tab, setTab] = useState<'objects' | 'variables' | 'styles'>('objects');
  const [selection, select] = useState<Selection | null>(null);
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [bottom, setBottom] = useState<'graph' | 'beats'>('graph');
  const [maximized, setMaximized] = useState<'canvas' | 'bottom' | null>(null);
  const [split, setSplit] = useState(54);
  const [drawingPolygon, setDrawingPolygon] = useState(false);
  const [polygonDraft, setPolygonDraft] = useState<Array<{ x: number; y: number }>>([]);
  const [pickingLayer, setPickingLayer] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ nodeId: string; epoch: number } | null>(null);

  useEffect(() => {
    setDrawingPolygon(false);
    setPolygonDraft([]);
    setPickingLayer(false);
    select((current) =>
      current && (current.kind === 'variable' || current.kind === 'style') ? current : null,
    );
  }, [page.id]);

  const variables = project.variables ?? [];
  const hotspots = page.hotspots ?? [];
  const graph = page.interactionGraph ?? EMPTY_GRAPH;
  const dialogue = page.dialogue ?? EMPTY_DIALOGUE;
  const styles = project.dialogueStyles;

  const exit =
    selection?.kind === 'exit' ? page.exits.find(({ id }) => id === selection.id) : undefined;
  const variable =
    selection?.kind === 'variable' ? variables.find(({ id }) => id === selection.id) : undefined;
  const style =
    selection?.kind === 'style' ? styles.find(({ id }) => id === selection.id) : undefined;
  const beat =
    selection?.kind === 'beat' ? dialogue.beats.find(({ id }) => id === selection.id) : undefined;
  const hotspot =
    selection?.kind === 'hotspot' ? hotspots.find(({ id }) => id === selection.id) : undefined;
  const graphNode =
    selection?.kind === 'node' ? graph.nodes.find(({ id }) => id === selection.id) : undefined;

  const previewStyle = style ?? dialogueStyleFor(dialogue, styles);

  function choose(next: Selection | null) {
    select(next);
    if (next) setRight(true);
  }

  const changeDialogue = (patch: Partial<PageDialogue>) =>
    onCommand({ type: 'dialogue.patch', pageId: page.id, dialogue: { ...dialogue, ...patch } });
  const changeStyle = (id: string, patch: Partial<DialogueStyle>) =>
    onCommand({ type: 'dialogueStyle.patch', styleId: id, patch });
  const changeGraph = (nextGraph: PageInteractionGraph) =>
    onCommand({ type: 'interactionGraph.set', pageId: page.id, graph: nextGraph });

  function addStyle(source?: DialogueStyle, nameOverride?: string) {
    const newStyle = createDialogueStyle(source, nameOverride);
    onCommand({ type: 'dialogueStyle.add', dialogueStyle: newStyle });
    choose({ kind: 'style', id: newStyle.id });
    return newStyle;
  }

  function addBeat() {
    if (dialogue.beats.length >= 200) return;
    const created = { id: uid(), speaker: '', text: '' };
    changeDialogue({ beats: [...dialogue.beats, created] });
    choose({ kind: 'beat', id: created.id });
    setBottom('beats');
    setMaximized((value) => (value === 'canvas' ? null : value));
  }

  function moveBeat(from: number, to: number) {
    if (from === to || to < 0 || to >= dialogue.beats.length) return;
    const beats = [...dialogue.beats];
    const [moved] = beats.splice(from, 1);
    beats.splice(to, 0, moved);
    changeDialogue({ beats });
  }

  function addRectHotspot() {
    if (hotspots.length >= 1000) return;
    setDrawingPolygon(false);
    setPolygonDraft([]);
    setPickingLayer(false);
    const width = Math.min(220, Math.max(80, Math.round(project.width * 0.18)));
    const height = Math.min(150, Math.max(60, Math.round(project.height * 0.2)));
    const offset = (hotspots.length % 5) * 24;
    const created: Hotspot = {
      id: uid(),
      name: '热区 ' + (hotspots.length + 1),
      kind: 'rect',
      rect: {
        x: Math.min(project.width - width, Math.round((project.width - width) / 2 + offset)),
        y: Math.min(project.height - height, Math.round((project.height - height) / 2 + offset)),
        width,
        height,
      },
      enabled: true,
    };
    onCommand({ type: 'hotspot.add', pageId: page.id, hotspot: created });
    choose({ kind: 'hotspot', id: created.id });
    setTab('objects');
    setMaximized((value) => (value === 'bottom' ? null : value));
  }

  function startPolygonHotspot() {
    if (hotspots.length >= 1000) return;
    setPickingLayer(false);
    setDrawingPolygon(true);
    setPolygonDraft([]);
    setTab('objects');
    setMaximized((value) => (value === 'bottom' ? null : value));
  }

  function finishPolygonHotspot() {
    if (polygonDraft.length < 3 || hotspots.length >= 1000) {
      setDrawingPolygon(false);
      setPolygonDraft([]);
      return;
    }
    const created: Hotspot = {
      id: uid(),
      name: '多边形热区 ' + (hotspots.length + 1),
      kind: 'polygon',
      points: polygonDraft.slice(0, 24),
      enabled: true,
    };
    onCommand({ type: 'hotspot.add', pageId: page.id, hotspot: created });
    setDrawingPolygon(false);
    setPolygonDraft([]);
    choose({ kind: 'hotspot', id: created.id });
  }

  function convertLayerToHotspot(layerId: string) {
    if (hotspots.length >= 1000) return;
    const layer = page.layers.find((item) => item.id === layerId);
    if (!layer) return;
    const existing = hotspots.find(
      (item) => item.kind === 'layer' && item.targetLayerId === layerId,
    );
    if (existing) {
      setPickingLayer(false);
      choose({ kind: 'hotspot', id: existing.id });
      return;
    }
    const created: Hotspot = {
      id: uid(),
      name: layer.name,
      kind: 'layer',
      targetLayerId: layer.id,
      enabled: true,
    };
    onCommand({ type: 'hotspot.add', pageId: page.id, hotspot: created });
    setPickingLayer(false);
    choose({ kind: 'hotspot', id: created.id });
  }

  function selectHotspotWithLink(hotspotId: string) {
    choose({ kind: 'hotspot', id: hotspotId });
    const targetHotspot = hotspots.find((h) => h.id === hotspotId);
    const matchingNode = graph.nodes.find(
      (node) =>
        (node.kind === 'event' &&
          (node.trigger.kind === 'hotspot-click' || node.trigger.kind === 'hotspot-hover') &&
          node.trigger.hotspotId === hotspotId) ||
        (targetHotspot?.kind === 'layer' &&
          targetHotspot.targetLayerId &&
          node.kind === 'action' &&
          node.action.kind === 'set-layer-visible' &&
          node.action.layerId === targetHotspot.targetLayerId),
    );
    if (matchingNode) {
      setFocusRequest((prev) => ({ nodeId: matchingNode.id, epoch: (prev?.epoch ?? 0) + 1 }));
    }
  }

  useEffect(() => {
    if (!toolRequest) return;
    onToolHandled();
    if (toolRequest === 'beat') addBeat();
    else if (toolRequest === 'rect') addRectHotspot();
    else if (toolRequest === 'polygon') startPolygonHotspot();
    // Tool requests are consumed once using the current page state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolRequest]);

  useEffect(() => {
    if (!drawingPolygon && !pickingLayer) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setDrawingPolygon(false);
        setPolygonDraft([]);
        setPickingLayer(false);
      } else if (event.key === 'Enter' && drawingPolygon && polygonDraft.length >= 3) {
        event.preventDefault();
        finishPolygonHotspot();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawingPolygon, pickingLayer, polygonDraft]);

  // Bidirectional highlight sets between canvas and logic graph
  const highlightedNodeIds = useMemo(() => {
    const ids = new Set<string>();
    if (!hotspot) return ids;
    for (const node of graph.nodes) {
      if (
        node.kind === 'event' &&
        (node.trigger.kind === 'hotspot-click' || node.trigger.kind === 'hotspot-hover') &&
        node.trigger.hotspotId === hotspot.id
      )
        ids.add(node.id);
      if (
        hotspot.kind === 'layer' &&
        hotspot.targetLayerId &&
        node.kind === 'action' &&
        node.action.kind === 'set-layer-visible' &&
        node.action.layerId === hotspot.targetLayerId
      )
        ids.add(node.id);
    }
    return ids;
  }, [hotspot, graph.nodes]);

  const { highlightedHotspotIds, highlightedLayerIds } = useMemo(() => {
    const hIds = new Set<string>();
    const lIds = new Set<string>();
    if (!graphNode) return { highlightedHotspotIds: hIds, highlightedLayerIds: lIds };
    if (
      graphNode.kind === 'event' &&
      (graphNode.trigger.kind === 'hotspot-click' || graphNode.trigger.kind === 'hotspot-hover')
    )
      hIds.add(graphNode.trigger.hotspotId);
    if (graphNode.kind === 'action' && graphNode.action.kind === 'set-layer-visible')
      lIds.add(graphNode.action.layerId);
    return { highlightedHotspotIds: hIds, highlightedLayerIds: lIds };
  }, [graphNode]);

  const guard = page.entryGuard;
  const fallbackPages = project.pages.filter(({ id }) => id !== page.id);
  const changeGuard = (nextGuard: PageEntryGuard | null) =>
    onCommand({ type: 'page.setEntryGuard', pageId: page.id, guard: nextGuard });
  const patchExit = (
    patch: Partial<Omit<Extract<Command, { type: 'exit.patch' }>, 'type' | 'pageId' | 'exitId'>>,
  ) => {
    if (exit) onCommand({ type: 'exit.patch', pageId: page.id, exitId: exit.id, ...patch });
  };
  const patchHotspot = (hotspotId: string, patch: Partial<Hotspot>) =>
    onCommand({
      type: 'hotspot.patch',
      pageId: page.id,
      hotspotId,
      patch: patch as Extract<Command, { type: 'hotspot.patch' }>['patch'],
    });

  return (
    <main className="interaction-workspace" aria-label="交互设计工作区">
      <aside className={'interaction-sidebar' + (left ? '' : ' collapsed')}>
        <button
          type="button"
          className="interaction-collapse"
          aria-expanded={left}
          onClick={() => setLeft(!left)}
        >
          {left ? '收起对象栏' : '展开对象栏'}
        </button>
        {left && (
          <>
            <Field name="当前页面">
              <select value={page.id} onChange={(event) => onPage(event.currentTarget.value)}>
                {project.pages.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="interaction-tabs" role="group" aria-label="交互资源">
              {(
                [
                  ['objects', '交互对象'],
                  ['variables', '变量表'],
                  ['styles', '阅读框'],
                ] as const
              ).map(([id, label]) => (
                <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
                  {label}
                </button>
              ))}
            </div>
            {tab === 'objects' && (
              <div className="interaction-list">
                <button
                  type="button"
                  aria-pressed={selection?.kind === 'guard'}
                  onClick={() => choose({ kind: 'guard' })}
                >
                  页面入口门禁{guard ? ' 🔒' : ''}
                </button>

                <div className="interaction-list-heading">
                  <span>画面热区（{hotspots.length}）</span>
                </div>
                <div className="interaction-button-row">
                  <button type="button" disabled={hotspots.length >= 1000} onClick={addRectHotspot}>
                    ＋ 矩形
                  </button>
                  <button
                    type="button"
                    aria-pressed={drawingPolygon}
                    disabled={hotspots.length >= 1000}
                    onClick={() =>
                      drawingPolygon
                        ? (setDrawingPolygon(false), setPolygonDraft([]))
                        : startPolygonHotspot()
                    }
                  >
                    ＋ 多边形
                  </button>
                  <button
                    type="button"
                    aria-pressed={pickingLayer}
                    disabled={!page.layers.length || hotspots.length >= 1000}
                    onClick={() => {
                      setDrawingPolygon(false);
                      setPolygonDraft([]);
                      setPickingLayer((value) => !value);
                    }}
                  >
                    图层转热区
                  </button>
                </div>
                {hotspots.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    aria-pressed={hotspot?.id === item.id}
                    onClick={() => selectHotspotWithLink(item.id)}
                  >
                    <span
                      className={'interaction-dot ' + (item.kind === 'layer' ? 'cyan' : 'orange')}
                    />
                    {item.name}
                  </button>
                ))}

                <div className="interaction-list-heading">
                  <span>页面出口（{page.exits.length}）</span>
                </div>
                {page.exits.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    aria-pressed={exit?.id === item.id}
                    onClick={() => choose({ kind: 'exit', id: item.id })}
                    title={item.condition && conditionSummary(item.condition, variables)}
                  >
                    {item.condition ? '◇ ' : ''}
                    {item.label || '继续'}
                  </button>
                ))}
              </div>
            )}
            {tab === 'styles' && (
              <div className="interaction-list">
                <DialogueSettings dialogue={dialogue} styles={styles} onChange={changeDialogue} />
                <button type="button" disabled={styles.length >= 50} onClick={() => addStyle()}>
                  ＋ 新建皮肤
                </button>
                {styles.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    aria-pressed={style?.id === item.id}
                    onClick={() => choose({ kind: 'style', id: item.id })}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            )}
            {tab === 'variables' && (
              <div className="interaction-list">
                <button
                  type="button"
                  disabled={variables.length >= 200}
                  onClick={() => {
                    const created: VariableDef = {
                      id: uid(),
                      name: '新变量',
                      type: 'number',
                      initialValue: 0,
                    };
                    onCommand({ type: 'variable.add', variable: created });
                    choose({ kind: 'variable', id: created.id });
                  }}
                >
                  ＋ 新建变量
                </button>
                {variables.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    aria-pressed={variable?.id === item.id}
                    onClick={() => choose({ kind: 'variable', id: item.id })}
                  >
                    {item.name} · {String(item.initialValue)}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </aside>

      <div className="interaction-center">
        {maximized !== 'bottom' && (
          <section
            className="interaction-canvas"
            aria-label="交互画布"
            style={{ flexBasis: maximized ? '100%' : split + '%' }}
          >
            <div className="interaction-section-bar">
              <span>交互画布</span>
              <span className="interaction-legend">
                <i className="interaction-dot orange" />
                热区
                <i className="interaction-dot cyan" />
                可点图层
                <i className="interaction-dot purple" />
                阅读框
              </span>
              {drawingPolygon && (
                <div className="interaction-mode-banner">
                  <span>绘制多边形（已放 {polygonDraft.length} 点）</span>
                  <button
                    type="button"
                    disabled={polygonDraft.length < 3}
                    onClick={finishPolygonHotspot}
                  >
                    完成多边形
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawingPolygon(false);
                      setPolygonDraft([]);
                    }}
                  >
                    取消
                  </button>
                </div>
              )}
              {pickingLayer && (
                <div className="interaction-mode-banner">
                  <span>点击画面图层转为可点热区</span>
                  <button type="button" onClick={() => setPickingLayer(false)}>
                    取消
                  </button>
                </div>
              )}
              <button
                type="button"
                aria-pressed={maximized === 'canvas'}
                onClick={() => setMaximized(maximized ? null : 'canvas')}
              >
                {maximized ? '恢复分屏' : '最大化画布'}
              </button>
            </div>
            <div className="interaction-stage">
              <Scene
                project={project}
                page={page}
                missing={missing}
                overlay={
                  <>
                    {(dialogue.enabled || style) && !drawingPolygon && !pickingLayer && (
                      <DialogueDesignOverlay
                        key={previewStyle.id}
                        style={previewStyle}
                        beat={beat ?? dialogue.beats[0]}
                        asset={(id) => assetURL(project, id)}
                        choices={page.exits.map((item) => item.label || '继续')}
                        onMove={(boxRect) => {
                          if (previewStyle !== DEFAULT_DIALOGUE_STYLE)
                            changeStyle(previewStyle.id, { boxRect });
                          else if (styles.length < 50) {
                            const created = addStyle(
                              { ...DEFAULT_DIALOGUE_STYLE, boxRect },
                              '新阅读框',
                            );
                            changeDialogue({ styleId: created.id });
                          }
                        }}
                      />
                    )}
                    <InteractionCanvasOverlay
                      project={project}
                      page={page}
                      selectedHotspotId={hotspot?.id ?? null}
                      highlightedHotspotIds={highlightedHotspotIds}
                      highlightedLayerIds={highlightedLayerIds}
                      drawingPolygon={drawingPolygon}
                      polygonDraft={polygonDraft}
                      pickingLayer={pickingLayer}
                      onSelectHotspot={selectHotspotWithLink}
                      onPatchHotspot={patchHotspot}
                      onAddPolygonPoint={(pt) =>
                        setPolygonDraft((prev) => (prev.length < 24 ? [...prev, pt] : prev))
                      }
                      onFinishPolygon={finishPolygonHotspot}
                      onConvertLayer={convertLayerToHotspot}
                    />
                  </>
                }
              />
            </div>
          </section>
        )}

        {!maximized && (
          <div
            className="interaction-split"
            role="separator"
            tabIndex={0}
            aria-label="交互画布与下方分区"
            aria-orientation="horizontal"
            aria-valuenow={Math.round(split)}
            aria-valuemin={20}
            aria-valuemax={80}
            onKeyDown={(event) => {
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                setSplit((value) =>
                  Math.min(80, Math.max(20, value + (event.key === 'ArrowDown' ? 5 : -5))),
                );
              }
            }}
            onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const region = event.currentTarget.parentElement?.getBoundingClientRect();
              if (region && region.height > 0)
                setSplit(
                  Math.min(80, Math.max(20, ((event.clientY - region.top) / region.height) * 100)),
                );
            }}
          />
        )}

        {maximized !== 'canvas' && (
          <section className="interaction-bottom" aria-label="交互编排">
            <div className="interaction-section-bar">
              <div className="interaction-tabs" role="group" aria-label="编排工具">
                <button
                  type="button"
                  aria-pressed={bottom === 'graph'}
                  onClick={() => setBottom('graph')}
                >
                  逻辑图
                </button>
                <button
                  type="button"
                  aria-pressed={bottom === 'beats'}
                  onClick={() => setBottom('beats')}
                >
                  对白节拍（{dialogue.beats.length}）
                </button>
              </div>
              <button
                type="button"
                aria-pressed={maximized === 'bottom'}
                onClick={() => setMaximized(maximized ? null : 'bottom')}
              >
                {maximized ? '恢复分屏' : '最大化下区'}
              </button>
            </div>
            {bottom === 'graph' && (
              <InteractionGraph
                project={project}
                page={page}
                selectedNodeId={graphNode?.id ?? null}
                highlightedNodeIds={highlightedNodeIds}
                focusRequest={focusRequest}
                onSelectNode={(id) => choose(id ? { kind: 'node', id } : null)}
                onChangeGraph={changeGraph}
              />
            )}
            {bottom === 'beats' && (
              <div className="interaction-beats">
                <button type="button" disabled={dialogue.beats.length >= 200} onClick={addBeat}>
                  ＋ 新增节拍
                </button>
                {dialogue.beats.map((item, index) => (
                  <div
                    className="interaction-beat-row"
                    key={item.id}
                    draggable
                    onDragStart={(event) =>
                      event.dataTransfer.setData('application/x-ubfoldia-dialogue-beat', item.id)
                    }
                    onDragOver={(event) => {
                      if (event.dataTransfer.types.includes('application/x-ubfoldia-dialogue-beat'))
                        event.preventDefault();
                    }}
                    onDrop={(event) => {
                      const id = event.dataTransfer.getData('application/x-ubfoldia-dialogue-beat');
                      const from = dialogue.beats.findIndex((b) => b.id === id);
                      if (from >= 0) moveBeat(from, index);
                    }}
                  >
                    <button
                      type="button"
                      className="interaction-beat-main"
                      aria-pressed={beat?.id === item.id}
                      onClick={() => choose({ kind: 'beat', id: item.id })}
                    >
                      <strong>{item.speaker || '旁白'}</strong>
                      <span>{item.text || '空白节拍'}</span>
                      {item.condition && (
                        <small title={conditionSummary(item.condition, variables)}>◇ 条件</small>
                      )}
                      {!!item.effects?.length && <small>{item.effects.length} 条变更</small>}
                      {item.voiceAssetId && (
                        <small>
                          {project.assets.find(({ id }) => id === item.voiceAssetId)?.name ??
                            '配音'}
                        </small>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={'上移节拍 ' + (index + 1)}
                      disabled={index === 0}
                      onClick={() => moveBeat(index, index - 1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={'下移节拍 ' + (index + 1)}
                      disabled={index + 1 === dialogue.beats.length}
                      onClick={() => moveBeat(index, index + 1)}
                    >
                      ↓
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      <aside
        className={'interaction-inspector' + (right ? '' : ' collapsed')}
        aria-label="交互检查器"
      >
        <button
          type="button"
          className="interaction-collapse"
          aria-expanded={right}
          onClick={() => setRight(!right)}
        >
          {right ? '收起检查器' : '展开检查器'}
        </button>
        {right && (
          <>
            {hotspot && (
              <HotspotInspector
                key={hotspot.id}
                project={project}
                page={page}
                hotspot={hotspot}
                onPatch={(patch) => patchHotspot(hotspot.id, patch)}
                onDelete={() => {
                  onCommand({ type: 'hotspot.delete', pageId: page.id, hotspotId: hotspot.id });
                  select(null);
                }}
                onChangeGraph={changeGraph}
                onSelectNode={(nodeId) => {
                  setBottom('graph');
                  choose({ kind: 'node', id: nodeId });
                }}
              />
            )}
            {graphNode && (
              <NodeInspector
                key={graphNode.id}
                project={project}
                page={page}
                node={graphNode}
                onReplace={(next) =>
                  changeGraph({
                    nodes: graph.nodes.map((item) => (item.id === next.id ? next : item)),
                    edges: graph.edges,
                  })
                }
                onDelete={() => {
                  changeGraph({
                    nodes: graph.nodes.filter((item) => item.id !== graphNode.id),
                    edges: graph.edges.filter(
                      (edge) => edge.source !== graphNode.id && edge.target !== graphNode.id,
                    ),
                  });
                  select(null);
                }}
              />
            )}
            {style && (
              <StyleInspector
                key={style.id}
                style={style}
                assets={project.assets}
                onChange={(patch) => changeStyle(style.id, patch)}
                onCopy={() => {
                  if (styles.length < 50) addStyle(style);
                }}
                onDelete={() => onCommand({ type: 'dialogueStyle.delete', styleId: style.id })}
              />
            )}
            {beat && (
              <BeatInspector
                key={beat.id}
                beat={beat}
                assets={project.assets}
                definitions={variables}
                playingId={playingId}
                onAudition={onAudition}
                onChange={(patch) =>
                  changeDialogue({
                    beats: dialogue.beats.map((item) =>
                      item.id === beat.id ? { ...item, ...patch } : item,
                    ),
                  })
                }
                onDelete={() => {
                  if (beat.voiceAssetId && playingId === beat.voiceAssetId) onStopAudition?.();
                  changeDialogue({
                    beats: dialogue.beats.filter((item) => item.id !== beat.id),
                  });
                }}
              />
            )}
            {variable && (
              <VariableInspector
                key={variable.id}
                definition={variable}
                project={project}
                onCommand={onCommand}
              />
            )}
            {exit && (
              <section key={exit.id}>
                <h3>{exit.label || '继续'}</h3>
                <ConditionFields
                  definitions={variables}
                  value={exit.condition}
                  onChange={(condition) => patchExit({ condition })}
                />
                {exit.condition && (
                  <Field name="条件不满足时">
                    <select
                      value={exit.whenLocked ?? 'hide'}
                      onChange={(event) =>
                        patchExit({
                          whenLocked: event.currentTarget.value === 'disable' ? 'disable' : 'hide',
                        })
                      }
                    >
                      <option value="hide">隐藏</option>
                      <option value="disable">置灰</option>
                    </select>
                  </Field>
                )}
                {exit.condition && exit.whenLocked === 'disable' && (
                  <Field name="锁定提示">
                    <CommitInput
                      maxLength={300}
                      value={exit.lockedHint ?? ''}
                      onCommit={(lockedHint) => patchExit({ lockedHint })}
                    />
                  </Field>
                )}
                <h4>点击后变更</h4>
                <EffectsFields
                  definitions={variables}
                  value={exit.effects}
                  onChange={(effects) => patchExit({ effects })}
                />
              </section>
            )}
            {selection?.kind === 'guard' && (
              <section>
                <h3>页面入口门禁</h3>
                <ConditionFields
                  definitions={variables}
                  value={guard?.condition}
                  onChange={(condition) =>
                    changeGuard(
                      condition ? { ...guard, onFail: guard?.onFail ?? 'block', condition } : null,
                    )
                  }
                />
                {guard && (
                  <>
                    <Field name="条件不满足时">
                      <select
                        value={guard.onFail}
                        onChange={(event) =>
                          changeGuard({
                            ...guard,
                            onFail: event.currentTarget.value === 'redirect' ? 'redirect' : 'block',
                            fallbackPageId:
                              event.currentTarget.value === 'redirect'
                                ? fallbackPages[0]?.id
                                : null,
                          })
                        }
                      >
                        <option value="block">阻止进入</option>
                        <option value="redirect" disabled={!fallbackPages.length}>
                          跳往其他页
                        </option>
                      </select>
                    </Field>
                    {guard.onFail === 'redirect' ? (
                      <Field name="重定向页面">
                        <select
                          value={guard.fallbackPageId ?? ''}
                          onChange={(event) =>
                            changeGuard({ ...guard, fallbackPageId: event.currentTarget.value })
                          }
                        >
                          {fallbackPages.map(({ id, name }) => (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : (
                      <Field name="阻止提示">
                        <CommitInput
                          value={guard.blockedHint ?? ''}
                          maxLength={300}
                          onCommit={(blockedHint) => changeGuard({ ...guard, blockedHint })}
                        />
                      </Field>
                    )}
                  </>
                )}
              </section>
            )}
            {!hotspot &&
              !graphNode &&
              !style &&
              !beat &&
              !variable &&
              !exit &&
              selection?.kind !== 'guard' && (
                <p className="muted">在左侧列表、交互画布或逻辑图中选择对象以编辑属性。</p>
              )}
          </>
        )}
      </aside>
    </main>
  );
}

function VariableInspector({
  definition,
  project,
  onCommand,
}: {
  definition: VariableDef;
  project: Project;
  onCommand: CommandHandler;
}) {
  const [enumRev, setEnumRev] = useState(0);
  const patch = (p: Partial<VariableDef>) =>
    onCommand({ type: 'variable.patch', variableId: definition.id, patch: p });
  const count = project.pages.reduce((total, page) => {
    const matches = (
      item:
        | { condition?: Parameters<typeof conditionSummary>[0]; effects?: { variableId: string }[] }
        | undefined,
    ) =>
      (item?.condition?.rules.filter(({ variableId }) => variableId === definition.id).length ??
        0) + (item?.effects?.filter(({ variableId }) => variableId === definition.id).length ?? 0);
    return (
      total +
      matches(page.entryGuard) +
      page.exits.reduce((sum, item) => sum + matches(item), 0) +
      (page.dialogue?.beats.reduce((sum, item) => sum + matches(item), 0) ?? 0) +
      (page.hotspots?.reduce(
        (sum, item) => sum + matches({ condition: item.visibleCondition }),
        0,
      ) ?? 0) +
      (page.interactionGraph?.nodes.reduce(
        (sum, node) =>
          sum +
          (node.kind === 'condition'
            ? matches(node)
            : node.kind === 'action' &&
                node.action.kind === 'mutate-variable' &&
                node.action.mutation.variableId === definition.id
              ? 1
              : 0),
        0,
      ) ?? 0)
    );
  }, 0);
  return (
    <section>
      <h3>隐藏变量</h3>
      <p className="muted">引用 {count} 处</p>
      <Field name="名称">
        <CommitInput
          value={definition.name}
          maxLength={80}
          required
          onCommit={(name) => patch({ name })}
        />
      </Field>
      <Field name="类型">
        <select
          value={definition.type}
          onChange={(event) => {
            const type = event.currentTarget.value as VariableType;
            patch({
              type,
              initialValue: type === 'number' ? 0 : type === 'boolean' ? false : '默认',
              min: undefined,
              max: undefined,
              options: type === 'enum' ? ['默认'] : undefined,
            });
          }}
        >
          <option value="number">数字</option>
          <option value="boolean">布尔</option>
          <option value="enum">枚举</option>
        </select>
      </Field>
      {definition.type === 'enum' && (
        <Field name="枚举项，每行一项">
          <textarea
            key={(definition.options?.join('\n') ?? '') + ':' + enumRev}
            defaultValue={definition.options?.join('\n')}
            onBlur={(event) => {
              const options = [
                ...new Set(
                  event.currentTarget.value
                    .split('\n')
                    .map((item) => item.trim())
                    .filter(Boolean),
                ),
              ];
              if (
                !options.length ||
                options.length > 32 ||
                options.some((item) => item.length > 80)
              ) {
                setEnumRev((r) => r + 1);
                return;
              }
              if (options.join('\n') === definition.options?.join('\n')) return;
              patch({
                options,
                initialValue: options.includes(String(definition.initialValue))
                  ? definition.initialValue
                  : options[0],
              });
              setEnumRev((r) => r + 1);
            }}
          />
        </Field>
      )}
      <Field name="初值">
        <ValueField
          definition={definition}
          value={definition.initialValue}
          onChange={(initialValue) => patch({ initialValue })}
        />
      </Field>
      {definition.type === 'number' &&
        (['min', 'max'] as const).map((bound) => (
          <Field key={bound} name={bound === 'min' ? '下限' : '上限'}>
            <CommitInput
              type="number"
              step="any"
              value={definition[bound] ?? ''}
              onCommit={(value) => patch({ [bound]: value === '' ? undefined : Number(value) })}
            />
          </Field>
        ))}
      <Field name="备注">
        <CommitInput
          value={definition.note ?? ''}
          maxLength={300}
          onCommit={(note) => patch({ note })}
        />
      </Field>
      <button
        type="button"
        className="danger"
        onClick={() => onCommand({ type: 'variable.delete', variableId: definition.id })}
      >
        删除变量
      </button>
    </section>
  );
}
