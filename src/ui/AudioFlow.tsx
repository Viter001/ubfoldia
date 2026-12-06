import { useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  NodeResizeControl,
  Position,
  ReactFlow,
  SelectionMode,
  useNodesState,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import type { AudioCue, Command, Project } from '../core/project';
import { MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB } from '../core/audio-effects';
import { audioCueCenter, clampAudioCuePatch, mergeAudioFlowNodes } from './audio-flow-model';
import { snapXToColumn } from './flow-layout';
import { FlowColumns } from './FlowWorkspace';
import { Field } from './RibbonControls';
import './audio-system.css';

type Props = {
  project: Project;
  cueId: string;
  cueFocusEpoch?: number;
  pages: string[];
  selectCue: (id: string) => void;
  selectPages: (ids: string[]) => void;
  command: (command: Command) => void;
  audition: (id: string) => void;
  playingId: string | null;
};
type Channel = AudioCue['channel'];
const channels = ['bgm', 'ambience'] as const;
const labels = { bgm: 'BGM', ambience: '环境音' };
function cueColor(cue: Pick<AudioCue, 'channel' | 'color'>) {
  return cue.color ?? (cue.channel === 'bgm' ? 'var(--accent)' : 'var(--edge-branch, #399caa)');
}
type CueNode = Node<
  {
    cue: AudioCue;
    resize: (x: number, width: number) => void;
    listen: () => void;
    playing: boolean;
  },
  'cue'
>;
type PageNode = Node<{ name: string; bound: boolean; boundColor?: string }, 'audioPage'>;
type FlowNode = CueNode | PageNode;

function CueCard({ data, selected }: NodeProps<CueNode>) {
  const { cue } = data;
  return (
    <div
      className={'cue-card ' + cue.channel + (selected ? ' chosen' : '')}
      style={{ borderColor: cue.color }}
    >
      {(['left', 'right'] as const).map((side) => (
        <NodeResizeControl
          key={side}
          position={side}
          resizeDirection="horizontal"
          minWidth={180}
          maxWidth={2400}
          onResizeEnd={(_, size) => data.resize(size.x, size.width)}
        />
      ))}
      <small>
        {labels[cue.channel]} · {cue.mode === 'stop' ? '淡出停止' : '播放'}
      </small>
      <strong>{cue.name}</strong>
      <span>
        {cue.mode === 'stop'
          ? '淡出 ' + cue.fadeOut + ' 秒'
          : cue.volumeDb + ' dB · 交叉淡化 ' + cue.crossfade + ' 秒'}
      </span>
      {cue.assetId && (
        <button className="nodrag" aria-label="试听音频卡" onClick={data.listen}>
          {data.playing ? '■' : '▶'}
        </button>
      )}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
function AudioPage({ data, selected }: NodeProps<PageNode>) {
  return (
    <div
      className={'cue-page' + (selected ? ' chosen' : '') + (data.bound ? ' bound' : '')}
      style={
        data.boundColor
          ? { borderColor: data.boundColor, boxShadow: 'inset 4px 0 ' + data.boundColor }
          : undefined
      }
    >
      <Handle type="target" position={Position.Top} />
      {data.name}
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        style={{ visibility: 'hidden' }}
      />
    </div>
  );
}
const nodeTypes = { cue: CueCard, audioPage: AudioPage };

function BindPages({
  project,
  pages,
  command,
  cueId,
}: Pick<Props, 'project' | 'pages' | 'command' | 'cueId'>) {
  const [targets, setTargets] = useState<Partial<Record<Channel, string>>>({});
  if (!pages.length) return null;
  return (
    <div className="cue-bind">
      <strong>批量连接音频卡 · 已选 {pages.length} 页</strong>
      {channels.map((channel) => {
        const options = project.audioCues.filter((cue) => cue.channel === channel);
        const selected =
          options.find((cue) => cue.id === targets[channel]) ??
          options.find((cue) => cue.id === cueId) ??
          options[0];
        const assign = (id: string | null) =>
          command({ type: 'globalAudio.assign', pageIds: pages, channel, cueId: id });
        return (
          <div key={channel}>
            <select
              aria-label={labels[channel] + ' 目标卡'}
              value={selected?.id ?? ''}
              onChange={(e) => setTargets({ ...targets, [channel]: e.target.value })}
            >
              {!options.length && <option value="">{labels[channel]} · 暂无卡片</option>}
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {labels[channel]} · {c.name}
                </option>
              ))}
            </select>
            <button disabled={!selected} onClick={() => selected && assign(selected.id)}>
              连接
            </button>
            <button onClick={() => assign(null)}>解绑</button>
          </div>
        );
      })}
    </div>
  );
}
export function AudioFlow(props: Props) {
  const {
    project,
    cueId,
    cueFocusEpoch,
    pages,
    selectCue,
    selectPages,
    command,
    audition,
    playingId,
  } = props;
  const [flow, setFlow] = useState<ReactFlowInstance<FlowNode> | null>(null);
  // Center the requested card after React Flow has mounted/measured it. Focusing
  // here (instead of racing fitView during card creation) also makes a second
  // jump from the timeline recenter an already-open audio view.
  useEffect(() => {
    if (!flow || !cueId) return;
    const cue = project.audioCues.find((item) => item.id === cueId);
    if (!cue) return;
    const frame = requestAnimationFrame(() => {
      const node = flow.getNode(cueId);
      const center = audioCueCenter(cue, node?.measured?.width ?? node?.width);
      void flow.setCenter(center.x, center.y, { zoom: 1, duration: 150 });
    });
    return () => cancelAnimationFrame(frame);
    // The cue id is the real focus intent; card geometry changes should not
    // recenter a card while the author is dragging it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow, cueId, cueFocusEpoch]);
  const [asset, setAsset] = useState('');
  const audio = project.assets.filter((a) => a.kind === 'audio');
  const source = audio.find((a) => a.id === asset) ?? audio[0];
  const initial = useMemo<FlowNode[]>(
    () => [
      ...project.pages.map((p) => {
        const boundCue = cueId
          ? project.audioCues.find(
              (cue) =>
                cue.id === cueId &&
                channels.some((channel) => p.globalAudio?.[channel]?.cueId === cue.id),
            )
          : undefined;
        return {
          id: p.id,
          type: 'audioPage' as const,
          position: { x: snapXToColumn(p.position.x), y: p.position.y },
          draggable: false,
          selected: pages.includes(p.id),
          data: {
            name: p.name,
            bound: !!boundCue,
            boundColor: boundCue && cueColor(boundCue),
          },
        };
      }),
      ...project.audioCues.map((cue) => ({
        id: cue.id,
        type: 'cue' as const,
        position: { x: cue.x, y: cue.y },
        width: cue.width,
        selected: cue.id === cueId,
        data: {
          cue,
          playing: !!cue.assetId && playingId === cue.assetId,
          listen: () => cue.assetId && audition(cue.assetId),
          resize: (x: number, width: number) =>
            command({
              type: 'audioCue.patch',
              cueId: cue.id,
              patch: clampAudioCuePatch({ x, width }),
            }),
        },
      })),
    ],
    [project, pages, cueId, playingId, audition, command],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(initial);
  useEffect(
    () => setNodes((current) => mergeAudioFlowNodes(current, initial)),
    [initial, setNodes],
  );
  useEffect(() => {
    const focus = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const n = flow?.getNode(id);
      if (n) {
        const width = n.measured?.width ?? n.width ?? 180;
        void flow?.setCenter(n.position.x + width / 2, n.position.y + 40, {
          zoom: 1,
          duration: 180,
        });
      }
    };
    const fit = () => void flow?.fitView({ padding: 0.12 });
    window.addEventListener('studio:fit-audio-flow', fit);
    window.addEventListener('studio:center-audio-node', focus);
    return () => {
      window.removeEventListener('studio:fit-audio-flow', fit);
      window.removeEventListener('studio:center-audio-node', focus);
    };
  }, [flow]);
  const edges = project.pages.flatMap((p) => [
    ...p.exits
      .filter((exit) => exit.target)
      .map((exit) => ({
        id: exit.id,
        source: p.id,
        target: exit.target!,
        selectable: false,
        style: { opacity: 0.16, pointerEvents: 'none' as const },
      })),
    ...channels.flatMap((channel) => {
      const id = p.globalAudio?.[channel]?.cueId;
      if (!id) return [];
      const cue = project.audioCues.find((item) => item.id === id);
      const color = cueColor(cue ?? { channel });
      return [
        {
          id: channel + p.id,
          source: id,
          target: p.id,
          style: { stroke: color, opacity: id === cueId ? 1 : 0.5 },
        },
      ];
    }),
  ]);
  function add(channel: Channel, mode: AudioCue['mode']) {
    if (mode === 'play' && !source) return;
    const id = crypto.randomUUID();
    const first = project.pages.find((p) => pages.includes(p.id)) ?? project.pages[0];
    command({
      type: 'audioCue.add',
      id,
      channel,
      mode,
      name: mode === 'stop' ? '淡出停止' : source.name,
      assetId: mode === 'stop' ? undefined : source.id,
      x: first?.position.x ?? 0,
      y: (first?.position.y ?? 0) - 125 - project.audioCues.length * 90,
      width: 320,
      volumeDb: 0,
      loop: true,
      fadeIn: 0.4,
      fadeOut: 0.6,
      crossfade: 0.8,
    });
    selectCue(id);
  }
  return (
    <main className="flow-canvas cue-canvas">
      <div className="cue-actions">
        <select
          aria-label="新卡音频素材"
          value={source?.id ?? ''}
          onChange={(e) => setAsset(e.target.value)}
        >
          {!audio.length && <option>请先导入音频素材</option>}
          {audio.map((a) => (
            <option value={a.id} key={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <button disabled={!source} onClick={() => add('bgm', 'play')}>
          ＋ BGM 卡
        </button>
        <button disabled={!source} onClick={() => add('ambience', 'play')}>
          ＋ 环境音卡
        </button>
        <button onClick={() => add('bgm', 'stop')}>＋ 淡出停止卡</button>
      </div>
      <ReactFlow<FlowNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onInit={setFlow}
        fitView
        minZoom={0.08}
        multiSelectionKeyCode={['Control', 'Meta']}
        selectionKeyCode="Shift"
        selectionMode={SelectionMode.Partial}
        deleteKeyCode={null}
        onSelectionEnd={() =>
          requestAnimationFrame(() =>
            selectPages(
              flow
                ?.getNodes()
                .filter((n) => n.type === 'audioPage' && n.selected)
                .map((n) => n.id) ?? [],
            ),
          )
        }
        onNodeClick={(e, n) => {
          if (n.type === 'cue') selectCue(n.id);
          else
            selectPages(
              e.ctrlKey || e.metaKey || e.shiftKey
                ? pages.includes(n.id)
                  ? pages.filter((id) => id !== n.id)
                  : [...pages, n.id]
                : [n.id],
            );
        }}
        onPaneClick={() => selectPages([])}
        onNodeDragStop={(_, n) => {
          if (n.type === 'cue')
            command({
              type: 'audioCue.patch',
              cueId: n.id,
              patch: clampAudioCuePatch(n.position),
            });
        }}
        onConnect={({ source, target }) => {
          const cue = project.audioCues.find((c) => c.id === source);
          if (cue && project.pages.some((p) => p.id === target))
            command({
              type: 'globalAudio.assign',
              channel: cue.channel,
              pageIds: [target],
              cueId: cue.id,
            });
        }}
      >
        <FlowColumns project={project} />
        <Background />
        <Controls />
      </ReactFlow>
      {pages.length > 0 && (
        <div className="cue-floating">
          <BindPages {...props} />
        </div>
      )}
    </main>
  );
}

export function AudioFlowInspector(props: Props) {
  const { project, cueId, command, selectPages, audition } = props;
  const [search, setSearch] = useState('');
  const cue = project.audioCues.find((c) => c.id === cueId);
  if (!cue)
    return (
      <aside className="inspector">
        <h3>音频编排</h3>
        <p>选择音频卡编辑属性。按住 Shift 框选页面可批量连接。</p>
        <BindPages {...props} />
      </aside>
    );
  const patch = (patch: Partial<AudioCue>) => command({ type: 'audioCue.patch', cueId, patch });
  const audio = project.assets.filter((a) => a.kind === 'audio');
  const linked = project.pages.filter((p) => p.globalAudio?.[cue.channel]?.cueId === cue.id);
  return (
    <aside className="inspector cue-inspector">
      <h3>音频卡属性</h3>
      <Field label="卡片名称" value={cue.name} onChange={(name) => patch({ name })} />
      <label>
        通道
        <select value={cue.channel} onChange={(e) => patch({ channel: e.target.value as Channel })}>
          {channels.map((c) => (
            <option key={c} value={c}>
              {labels[c]}
            </option>
          ))}
        </select>
      </label>
      <label>
        模式
        <select
          value={cue.mode}
          onChange={(e) =>
            patch(
              e.target.value === 'stop'
                ? { mode: 'stop', assetId: null }
                : { mode: 'play', assetId: audio[0]?.id },
            )
          }
        >
          <option value="play" disabled={!audio.length}>
            播放曲目
          </option>
          <option value="stop">淡出停止</option>
        </select>
      </label>
      {cue.mode === 'play' && (
        <>
          <input
            aria-label="搜索音频素材"
            placeholder="搜索音频素材"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <label>
            素材
            <select value={cue.assetId ?? ''} onChange={(e) => patch({ assetId: e.target.value })}>
              {audio
                .filter((a) => a.id === cue.assetId || a.name.includes(search))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
          <button onClick={() => cue.assetId && audition(cue.assetId)}>
            {props.playingId === cue.assetId ? '停止试听' : '试听素材'}
          </button>
        </>
      )}
      {(
        [
          ['volumeDb', '基础分贝 dB'],
          ['fadeIn', '淡入（秒）'],
          ['fadeOut', '淡出（秒）'],
          ['crossfade', '交叉淡化（秒）'],
        ] as const
      ).map(([key, label]) => (
        <Field
          key={key}
          label={label}
          type="number"
          step={0.1}
          min={key === 'volumeDb' ? MIN_AUDIO_GAIN_DB : 0}
          max={key === 'volumeDb' ? MAX_AUDIO_GAIN_DB : 15}
          value={cue[key]}
          onChange={(v) => patch(clampAudioCuePatch({ [key]: Number(v) } as Partial<AudioCue>))}
        />
      ))}
      <label>
        <input
          type="checkbox"
          checked={cue.loop}
          onChange={(e) => patch({ loop: e.target.checked })}
        />{' '}
        循环
      </label>
      <Field
        label="颜色标签"
        type="color"
        value={cue.color ?? '#bca757'}
        onChange={(color) => patch({ color })}
      />
      <button onClick={() => selectPages([])}>框选 / 点选目标页</button>
      <BindPages {...props} />
      <strong>已连接页面 · {linked.length}</strong>
      {linked.map((p) => (
        <div key={p.id}>
          <button
            onClick={() => {
              selectPages([p.id]);
              window.dispatchEvent(new CustomEvent('studio:center-audio-node', { detail: p.id }));
            }}
          >
            {p.name}
          </button>
          <button
            onClick={() =>
              command({
                type: 'globalAudio.assign',
                pageIds: [p.id],
                channel: cue.channel,
                cueId: null,
              })
            }
          >
            解绑
          </button>
        </div>
      ))}
      <button className="danger" onClick={() => command({ type: 'audioCue.delete', cueId })}>
        删除音频卡
      </button>
    </aside>
  );
}
