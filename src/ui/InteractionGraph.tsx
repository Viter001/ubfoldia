import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import type {
  ActionBlockOp,
  EventBlockTrigger,
  InteractionEdge,
  InteractionNode,
  Page,
  PageInteractionGraph,
  Project,
} from '../core/project';
import { uid } from '../core/ids';
import { conditionSummary } from '../core/interaction-runtime';

export const EMPTY_GRAPH: PageInteractionGraph = { nodes: [], edges: [] };

export function autoLayoutInteractionGraph(graph: PageInteractionGraph): PageInteractionGraph {
  const rankMap: Record<InteractionNode['kind'], number> = {
    event: 0,
    condition: 1,
    action: 2,
    navigate: 3,
  };
  const buckets: Record<number, InteractionNode[]> = { 0: [], 1: [], 2: [], 3: [] };
  for (const node of graph.nodes) buckets[rankMap[node.kind]].push(node);
  const nextNodes = graph.nodes.map((node) => {
    const col = rankMap[node.kind];
    const row = buckets[col].findIndex((item) => item.id === node.id);
    return { ...node, x: 40 + col * 270, y: 36 + row * 124 };
  });
  return { nodes: nextNodes, edges: graph.edges };
}

function summarizeTrigger(page: Page, trigger: EventBlockTrigger): string {
  if (trigger.kind === 'page-enter') return '进入本页时';
  if (trigger.kind === 'timeline-marker') {
    const label = page.markers.find((m) => m.id === trigger.markerId)?.label ?? '标记';
    return '时间标记「' + label + '」';
  }
  const name = page.hotspots?.find((h) => h.id === trigger.hotspotId)?.name ?? '热区';
  return (trigger.kind === 'hotspot-click' ? '点击热区「' : '悬停热区「') + name + '」';
}

function summarizeAction(project: Project, page: Page, action: ActionBlockOp): string {
  if (action.kind === 'mutate-variable') {
    const name = project.variables.find((v) => v.id === action.mutation.variableId)?.name ?? '变量';
    const op = { set: '=', add: '+', sub: '−', toggle: '反转' }[action.mutation.op];
    return (
      '变量「' +
      name +
      '」' +
      op +
      (action.mutation.op === 'toggle' ? '' : ' ' + String(action.mutation.value ?? ''))
    );
  }
  if (action.kind === 'set-layer-visible') {
    const name = page.layers.find((l) => l.id === action.layerId)?.name ?? '图层';
    const mode = { show: '显示', hide: '隐藏', toggle: '切换显隐' }[action.mode];
    return mode + '「' + name + '」';
  }
  if (action.kind === 'play-sfx') {
    const name = project.assets.find((a) => a.id === action.assetId)?.name ?? '音效';
    return '播放音效「' + name + '」';
  }
  if (action.kind === 'set-global-audio') {
    const ch = action.channel === 'bgm' ? 'BGM' : '环境音';
    const cue = action.cueId ? project.audioCues.find((c) => c.id === action.cueId)?.name : null;
    return cue ? ch + ' → 「' + cue + '」' : '停止 ' + ch;
  }
  if (action.kind === 'jump-beat') {
    const beat = page.dialogue?.beats.find((b) => b.id === action.beatId);
    return '跳对白「' + (beat?.speaker || beat?.text.slice(0, 12) || '节拍') + '」';
  }
  return '提示：' + action.message.slice(0, 16);
}

function summarizeNode(project: Project, page: Page, node: InteractionNode): string {
  if (node.kind === 'event') return summarizeTrigger(page, node.trigger);
  if (node.kind === 'condition') return conditionSummary(node.condition, project.variables ?? []);
  if (node.kind === 'action') return summarizeAction(project, page, node.action);
  const target = node.target;
  if (target.kind === 'exit') {
    const label = page.exits.find((e) => e.id === target.exitId)?.label || '继续';
    return '走出口「' + label + '」';
  }
  const pageName = project.pages.find((p) => p.id === target.pageId)?.name ?? '目标页';
  return '跳往《' + pageName + '》';
}

const KIND_TITLES: Record<InteractionNode['kind'], string> = {
  event: '事件',
  condition: '条件',
  action: '动作',
  navigate: '跳转',
};

type GraphFlowNode = Node<
  {
    node: InteractionNode;
    title: string;
    summary: string;
    highlighted: boolean;
  },
  'interactionBlock'
>;

function InteractionBlockCard({ data, selected }: NodeProps<GraphFlowNode>) {
  const { node, title, summary, highlighted } = data;
  return (
    <div
      data-graph-node={node.id}
      className={
        'interaction-block ' +
        node.kind +
        (selected ? ' chosen' : '') +
        (highlighted ? ' linked' : '')
      }
    >
      {node.kind !== 'event' && <Handle type="target" position={Position.Left} />}
      <div className="interaction-block-head">
        <span className="interaction-block-kind">{title}</span>
        {node.kind === 'action' && node.once && (
          <span className="interaction-block-once">单次</span>
        )}
      </div>
      <strong>{node.label || summary}</strong>
      {node.label && <small>{summary}</small>}
      {(node.kind === 'event' || node.kind === 'action') && (
        <Handle type="source" id="out" position={Position.Right} />
      )}
      {node.kind === 'condition' && (
        <>
          <Handle
            type="source"
            id="true"
            position={Position.Right}
            style={{ top: '34%' }}
            title="条件为真"
          />
          <Handle
            type="source"
            id="false"
            position={Position.Right}
            style={{ top: '72%' }}
            title="条件为假"
          />
          <span className="interaction-handle-tag true">真</span>
          <span className="interaction-handle-tag false">假</span>
        </>
      )}
    </div>
  );
}

const nodeTypes = { interactionBlock: InteractionBlockCard };

export function InteractionGraph({
  project,
  page,
  selectedNodeId,
  highlightedNodeIds,
  focusRequest,
  onSelectNode,
  onChangeGraph,
}: {
  project: Project;
  page: Page;
  selectedNodeId: string | null;
  highlightedNodeIds: ReadonlySet<string>;
  focusRequest: { nodeId: string; epoch: number } | null;
  onSelectNode: (id: string | null) => void;
  onChangeGraph: (graph: PageInteractionGraph) => void;
}) {
  const graph = page.interactionGraph ?? EMPTY_GRAPH;
  const [flow, setFlow] = useState<ReactFlowInstance<GraphFlowNode> | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const dragGuard = useRef(false);

  const flowNodes = useMemo<GraphFlowNode[]>(
    () =>
      graph.nodes.map((node) => ({
        id: node.id,
        type: 'interactionBlock',
        position: { x: node.x, y: node.y },
        selected: node.id === selectedNodeId,
        data: {
          node,
          title: KIND_TITLES[node.kind],
          summary: summarizeNode(project, page, node),
          highlighted: highlightedNodeIds.has(node.id),
        },
      })),
    [graph.nodes, project, page, selectedNodeId, highlightedNodeIds],
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<GraphFlowNode>(flowNodes);
  useEffect(() => {
    setNodes((prev) => {
      const prevById = new Map(prev.map((item) => [item.id, item]));
      return flowNodes.map((next) => {
        const existing = prevById.get(next.id);
        return existing
          ? {
              ...next,
              measured: existing.measured,
              ...(existing.dragging ? { position: existing.position, dragging: true } : {}),
            }
          : next;
      });
    });
  }, [flowNodes, setNodes]);

  useEffect(() => {
    if (!focusRequest || !flow) return;
    const target = graph.nodes.find((node) => node.id === focusRequest.nodeId);
    if (!target) return;
    void flow.setCenter(target.x + 100, target.y + 40, { zoom: 1, duration: 180 });
  }, [focusRequest, flow, graph.nodes]);

  const flowEdges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        sourceHandle: edge.sourceHandle,
        target: edge.target,
        selected: edge.id === selectedEdgeId,
        label:
          edge.sourceHandle === 'true' ? '真' : edge.sourceHandle === 'false' ? '假' : undefined,
        style: {
          stroke:
            edge.sourceHandle === 'true'
              ? '#22c55e'
              : edge.sourceHandle === 'false'
                ? '#f43f5e'
                : 'var(--accent)',
          strokeWidth: edge.id === selectedEdgeId ? 2.6 : 1.8,
        },
      })),
    [graph.edges, selectedEdgeId],
  );

  function addNode(kind: InteractionNode['kind']) {
    if (graph.nodes.length >= 120) return;
    const x = 40 + (graph.nodes.length % 4) * 240;
    const y = 36 + Math.floor(graph.nodes.length / 4) * 116;
    const id = uid();
    let created: InteractionNode | null = null;
    if (kind === 'event') {
      const firstHotspot = page.hotspots?.[0];
      created = {
        id,
        kind: 'event',
        x,
        y,
        trigger: firstHotspot
          ? { kind: 'hotspot-click', hotspotId: firstHotspot.id }
          : { kind: 'page-enter' },
      };
    } else if (kind === 'condition') {
      const firstVar = project.variables[0];
      if (!firstVar) return;
      created = {
        id,
        kind: 'condition',
        x,
        y,
        condition: {
          match: 'all',
          rules: [{ variableId: firstVar.id, op: 'eq', value: firstVar.initialValue }],
        },
      };
    } else if (kind === 'action') {
      const firstVar = project.variables[0];
      const firstLayer = page.layers[0];
      const action: ActionBlockOp = firstVar
        ? {
            kind: 'mutate-variable',
            mutation: { variableId: firstVar.id, op: 'set', value: firstVar.initialValue },
          }
        : firstLayer
          ? { kind: 'set-layer-visible', layerId: firstLayer.id, mode: 'toggle' }
          : { kind: 'show-notice', message: '已触发交互' };
      created = { id, kind: 'action', x, y, action };
    } else {
      const firstExit = page.exits[0];
      const fallbackPage = project.pages.find((p) => p.id !== page.id) ?? project.pages[0];
      if (!firstExit && !fallbackPage) return;
      created = {
        id,
        kind: 'navigate',
        x,
        y,
        target: firstExit
          ? { kind: 'exit', exitId: firstExit.id }
          : { kind: 'page', pageId: fallbackPage.id },
      };
    }
    if (!created) return;
    onChangeGraph({ nodes: [...graph.nodes, created], edges: graph.edges });
    onSelectNode(created.id);
    setSelectedEdgeId(null);
  }

  function deleteSelection() {
    if (selectedNodeId) {
      onChangeGraph({
        nodes: graph.nodes.filter((n) => n.id !== selectedNodeId),
        edges: graph.edges.filter(
          (e) => e.source !== selectedNodeId && e.target !== selectedNodeId,
        ),
      });
      onSelectNode(null);
      return;
    }
    if (selectedEdgeId) {
      onChangeGraph({
        nodes: graph.nodes,
        edges: graph.edges.filter((e) => e.id !== selectedEdgeId),
      });
      setSelectedEdgeId(null);
    }
  }

  function handleConnect(connection: Connection) {
    if (!connection.source || !connection.target || connection.source === connection.target) return;
    if (graph.edges.length >= 240) return;
    const sourceNode = graph.nodes.find((n) => n.id === connection.source);
    if (!sourceNode || sourceNode.kind === 'navigate') return;
    const handle: InteractionEdge['sourceHandle'] =
      sourceNode.kind === 'condition'
        ? connection.sourceHandle === 'false'
          ? 'false'
          : 'true'
        : 'out';
    const duplicate = graph.edges.some(
      (e) =>
        e.source === connection.source &&
        e.target === connection.target &&
        e.sourceHandle === handle,
    );
    if (duplicate) return;
    onChangeGraph({
      nodes: graph.nodes,
      edges: [
        ...graph.edges,
        { id: uid(), source: connection.source, sourceHandle: handle, target: connection.target },
      ],
    });
  }

  const hasVariables = project.variables.length > 0;
  const hasNavigateTarget = page.exits.length > 0 || project.pages.length > 0;

  return (
    <div
      className="interaction-graph-shell"
      onKeyDown={(event) => {
        if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea'))
          return;
        if (event.key === 'Delete' || event.key === 'Backspace') {
          if (selectedNodeId || selectedEdgeId) {
            event.preventDefault();
            deleteSelection();
          }
        }
      }}
    >
      <div className="interaction-graph-toolbar" role="toolbar" aria-label="逻辑图工具">
        <button type="button" disabled={graph.nodes.length >= 120} onClick={() => addNode('event')}>
          ＋ 事件
        </button>
        <button
          type="button"
          disabled={!hasVariables || graph.nodes.length >= 120}
          title={hasVariables ? '添加条件分叉节点' : '请先在变量表创建至少一个隐藏变量'}
          onClick={() => addNode('condition')}
        >
          ＋ 条件
        </button>
        <button
          type="button"
          disabled={graph.nodes.length >= 120}
          onClick={() => addNode('action')}
        >
          ＋ 动作
        </button>
        <button
          type="button"
          disabled={!hasNavigateTarget || graph.nodes.length >= 120}
          onClick={() => addNode('navigate')}
        >
          ＋ 跳转
        </button>
        <span className="interaction-toolbar-sep" />
        <button
          type="button"
          disabled={graph.nodes.length === 0}
          onClick={() => {
            onChangeGraph(autoLayoutInteractionGraph(graph));
            requestAnimationFrame(() => void flow?.fitView({ padding: 0.16 }));
          }}
        >
          一键排布
        </button>
        <button
          type="button"
          className="danger"
          disabled={!selectedNodeId && !selectedEdgeId}
          onClick={deleteSelection}
        >
          删除所选
        </button>
      </div>
      <div className="interaction-graph-canvas">
        <ReactFlow<GraphFlowNode>
          nodes={nodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onInit={setFlow}
          onConnect={handleConnect}
          onNodeClick={(_, node) => {
            onSelectNode(node.id);
            setSelectedEdgeId(null);
          }}
          onEdgeClick={(_, edge) => {
            setSelectedEdgeId(edge.id);
            onSelectNode(null);
          }}
          onPaneClick={() => {
            onSelectNode(null);
            setSelectedEdgeId(null);
          }}
          onNodeDragStart={() => {
            dragGuard.current = true;
          }}
          onNodeDragStop={(_, dragged) => {
            dragGuard.current = false;
            const nextX = Math.round(dragged.position.x);
            const nextY = Math.round(dragged.position.y);
            const orig = graph.nodes.find((n) => n.id === dragged.id);
            if (!orig || (orig.x === nextX && orig.y === nextY)) return;
            onChangeGraph({
              nodes: graph.nodes.map((n) =>
                n.id === dragged.id ? { ...n, x: nextX, y: nextY } : n,
              ),
              edges: graph.edges,
            });
          }}
          deleteKeyCode={null}
          fitView
          minZoom={0.2}
          maxZoom={2}
        >
          <Background />
          <Controls showInteractive={false} />
        </ReactFlow>
        {graph.nodes.length === 0 && (
          <div className="interaction-graph-empty">
            暂无逻辑节点：点击上方「＋ 事件」或在右侧选中热区使用「一步直绑」快速生成连线。
          </div>
        )}
      </div>
    </div>
  );
}
