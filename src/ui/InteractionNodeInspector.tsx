import { useState } from 'react';
import { MAX_AUDIO_GAIN_DB } from '../core/audio-effects';
import type {
  ActionBlockOp,
  EventBlockTrigger,
  Hotspot,
  InteractionNode,
  NavigateBlockTarget,
  Page,
  PageInteractionGraph,
  Project,
} from '../core/project';
import { uid } from '../core/ids';
import { AssetSelect } from './DialogueDesign';
import { CommitInput, ConditionFields, Field, MutationFields } from './InteractionFields';
import { EMPTY_GRAPH } from './InteractionGraph';

type QuickBindKind =
  | 'page'
  | 'exit'
  | 'mutate-variable'
  | 'set-layer-visible'
  | 'play-sfx'
  | 'set-global-audio'
  | 'jump-beat'
  | 'show-notice';

export function HotspotInspector({
  project,
  page,
  hotspot,
  onPatch,
  onDelete,
  onChangeGraph,
  onSelectNode,
}: {
  project: Project;
  page: Page;
  hotspot: Hotspot;
  onPatch: (patch: Partial<Hotspot>) => void;
  onDelete: () => void;
  onChangeGraph: (graph: PageInteractionGraph) => void;
  onSelectNode: (nodeId: string) => void;
}) {
  const variables = project.variables ?? [];
  const otherPages = project.pages.filter((p) => p.id !== page.id);
  const audioAssets = project.assets.filter((a) => a.kind === 'audio');
  const beats = page.dialogue?.beats ?? [];

  const [bindKind, setBindKind] = useState<QuickBindKind>(
    otherPages.length ? 'page' : variables.length ? 'mutate-variable' : 'show-notice',
  );
  const [targetPageId, setTargetPageId] = useState(otherPages[0]?.id ?? page.id);
  const [targetExitId, setTargetExitId] = useState(page.exits[0]?.id ?? '');
  const [targetVarId, setTargetVarId] = useState(variables[0]?.id ?? '');
  const [targetLayerId, setTargetLayerId] = useState(page.layers[0]?.id ?? '');
  const [layerMode, setLayerMode] = useState<'show' | 'hide' | 'toggle'>('show');
  const [sfxAssetId, setSfxAssetId] = useState(audioAssets[0]?.id ?? '');
  const [cueChannel, setCueChannel] = useState<'bgm' | 'ambience'>('bgm');
  const [cueId, setCueId] = useState<string>(
    project.audioCues.find((c) => c.channel === 'bgm')?.id ?? '',
  );
  const [beatId, setBeatId] = useState(beats[0]?.id ?? '');
  const [noticeText, setNoticeText] = useState('发现了新线索');

  function applyQuickBind() {
    const graph = page.interactionGraph ?? EMPTY_GRAPH;
    if (graph.nodes.length + 2 > 120 || graph.edges.length + 1 > 240) return;
    const row = graph.nodes.filter((n) => n.kind === 'event').length;
    const baseY = 36 + row * 120;
    const eventNode: InteractionNode = {
      id: uid(),
      kind: 'event',
      x: 40,
      y: baseY,
      trigger: { kind: 'hotspot-click', hotspotId: hotspot.id },
    };
    let targetNode: InteractionNode | null = null;
    if (bindKind === 'page') {
      const pid = project.pages.some((p) => p.id === targetPageId)
        ? targetPageId
        : (otherPages[0]?.id ?? page.id);
      if (pid)
        targetNode = {
          id: uid(),
          kind: 'navigate',
          x: 340,
          y: baseY,
          target: { kind: 'page', pageId: pid },
        };
    } else if (bindKind === 'exit') {
      const eid = page.exits.some((e) => e.id === targetExitId) ? targetExitId : page.exits[0]?.id;
      if (eid)
        targetNode = {
          id: uid(),
          kind: 'navigate',
          x: 340,
          y: baseY,
          target: { kind: 'exit', exitId: eid },
        };
    } else if (bindKind === 'mutate-variable') {
      const def = variables.find((v) => v.id === targetVarId) ?? variables[0];
      if (def)
        targetNode = {
          id: uid(),
          kind: 'action',
          x: 340,
          y: baseY,
          action: {
            kind: 'mutate-variable',
            mutation: {
              variableId: def.id,
              op: def.type === 'number' ? 'add' : def.type === 'boolean' ? 'toggle' : 'set',
              ...(def.type === 'boolean'
                ? {}
                : { value: def.type === 'number' ? 1 : def.initialValue }),
            },
          },
        };
    } else if (bindKind === 'set-layer-visible') {
      const lid = page.layers.some((l) => l.id === targetLayerId)
        ? targetLayerId
        : page.layers[0]?.id;
      if (lid)
        targetNode = {
          id: uid(),
          kind: 'action',
          x: 340,
          y: baseY,
          action: { kind: 'set-layer-visible', layerId: lid, mode: layerMode },
        };
    } else if (bindKind === 'play-sfx') {
      const aid = audioAssets.some((a) => a.id === sfxAssetId) ? sfxAssetId : audioAssets[0]?.id;
      if (aid)
        targetNode = {
          id: uid(),
          kind: 'action',
          x: 340,
          y: baseY,
          action: { kind: 'play-sfx', assetId: aid, volumeDb: 0 },
        };
    } else if (bindKind === 'set-global-audio') {
      const matchedCue = project.audioCues.find((c) => c.id === cueId && c.channel === cueChannel);
      targetNode = {
        id: uid(),
        kind: 'action',
        x: 340,
        y: baseY,
        action: { kind: 'set-global-audio', channel: cueChannel, cueId: matchedCue?.id ?? null },
      };
    } else if (bindKind === 'jump-beat') {
      const bid = beats.some((b) => b.id === beatId) ? beatId : beats[0]?.id;
      if (bid)
        targetNode = {
          id: uid(),
          kind: 'action',
          x: 340,
          y: baseY,
          action: { kind: 'jump-beat', beatId: bid },
        };
    } else if (bindKind === 'show-notice') {
      targetNode = {
        id: uid(),
        kind: 'action',
        x: 340,
        y: baseY,
        action: { kind: 'show-notice', message: noticeText.trim() || '发现了新线索' },
      };
    }
    if (!targetNode) return;
    onChangeGraph({
      nodes: [...graph.nodes, eventNode, targetNode],
      edges: [
        ...graph.edges,
        { id: uid(), source: eventNode.id, sourceHandle: 'out', target: targetNode.id },
      ],
    });
    onSelectNode(targetNode.id);
  }

  return (
    <section>
      <h3>
        {hotspot.kind === 'layer'
          ? '可点击图层热区'
          : hotspot.kind === 'polygon'
            ? '多边形热区'
            : '矩形热区'}
      </h3>
      <Field name="热区名称">
        <CommitInput
          value={hotspot.name}
          required
          maxLength={120}
          onCommit={(name) => onPatch({ name })}
        />
      </Field>
      <Field name="启用热区">
        <input
          type="checkbox"
          checked={hotspot.enabled !== false}
          onChange={(event) => onPatch({ enabled: event.currentTarget.checked })}
        />
      </Field>
      <Field name="悬停提示">
        <CommitInput
          value={hotspot.tooltip ?? ''}
          maxLength={300}
          onCommit={(tooltip) => onPatch({ tooltip: tooltip || undefined })}
        />
      </Field>
      {hotspot.kind === 'rect' && hotspot.rect && (
        <div className="interaction-field-pair">
          {(
            [
              ['x', 'X'],
              ['y', 'Y'],
              ['width', '宽'],
              ['height', '高'],
            ] as const
          ).map(([key, label]) => (
            <Field key={key} name={label}>
              <CommitInput
                type="number"
                required
                min={key === 'width' || key === 'height' ? 16 : 0}
                max={key === 'x' || key === 'width' ? project.width : project.height}
                value={Math.round(hotspot.rect![key])}
                onCommit={(value) => onPatch({ rect: { ...hotspot.rect!, [key]: Number(value) } })}
              />
            </Field>
          ))}
        </div>
      )}
      {hotspot.kind === 'layer' && (
        <Field name="绑定图层">
          <select
            value={hotspot.targetLayerId ?? ''}
            onChange={(event) => onPatch({ targetLayerId: event.currentTarget.value })}
          >
            {page.layers.map((layer) => (
              <option key={layer.id} value={layer.id}>
                {layer.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {hotspot.kind === 'polygon' && hotspot.points && (
        <p className="muted">共 {hotspot.points.length} 个顶点（可在画布直接拖拽橙色顶点）</p>
      )}
      <h4>生效条件</h4>
      <ConditionFields
        definitions={variables}
        value={hotspot.visibleCondition}
        onChange={(visibleCondition) =>
          onPatch({ visibleCondition: visibleCondition ?? undefined })
        }
      />

      <fieldset className="interaction-quick-bind">
        <legend>一步直绑（点击后自动生成逻辑块）</legend>
        <Field name="触发结果">
          <select
            value={bindKind}
            onChange={(event) => setBindKind(event.currentTarget.value as QuickBindKind)}
          >
            <option value="page">跳往指定页面</option>
            <option value="exit" disabled={!page.exits.length}>
              执行页面出口
            </option>
            <option value="mutate-variable" disabled={!variables.length}>
              修改隐藏变量
            </option>
            <option value="set-layer-visible" disabled={!page.layers.length}>
              切换图层显隐
            </option>
            <option value="jump-beat" disabled={!beats.length}>
              打开对白节拍
            </option>
            <option value="play-sfx" disabled={!audioAssets.length}>
              播放单次音效
            </option>
            <option value="set-global-audio">切换全局音频</option>
            <option value="show-notice">显示读者提示条</option>
          </select>
        </Field>
        {bindKind === 'page' && (
          <Field name="目标页面">
            <select
              value={targetPageId}
              onChange={(event) => setTargetPageId(event.currentTarget.value)}
            >
              {project.pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {bindKind === 'exit' && (
          <Field name="目标出口">
            <select
              value={targetExitId}
              onChange={(event) => setTargetExitId(event.currentTarget.value)}
            >
              {page.exits.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label || '继续'}
                </option>
              ))}
            </select>
          </Field>
        )}
        {bindKind === 'mutate-variable' && (
          <Field name="目标变量">
            <select
              value={targetVarId}
              onChange={(event) => setTargetVarId(event.currentTarget.value)}
            >
              {variables.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {bindKind === 'set-layer-visible' && (
          <>
            <Field name="目标图层">
              <select
                value={targetLayerId}
                onChange={(event) => setTargetLayerId(event.currentTarget.value)}
              >
                {page.layers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field name="显隐模式">
              <select
                value={layerMode}
                onChange={(event) =>
                  setLayerMode(event.currentTarget.value as 'show' | 'hide' | 'toggle')
                }
              >
                <option value="show">显示</option>
                <option value="hide">隐藏</option>
                <option value="toggle">切换显隐</option>
              </select>
            </Field>
          </>
        )}
        {bindKind === 'play-sfx' && (
          <Field name="音效素材">
            <select
              value={sfxAssetId}
              onChange={(event) => setSfxAssetId(event.currentTarget.value)}
            >
              {audioAssets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {bindKind === 'set-global-audio' && (
          <>
            <Field name="通道">
              <select
                value={cueChannel}
                onChange={(event) => setCueChannel(event.currentTarget.value as 'bgm' | 'ambience')}
              >
                <option value="bgm">BGM</option>
                <option value="ambience">环境音</option>
              </select>
            </Field>
            <Field name="音频卡">
              <select value={cueId} onChange={(event) => setCueId(event.currentTarget.value)}>
                <option value="">淡出停止通道</option>
                {project.audioCues
                  .filter((c) => c.channel === cueChannel)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </Field>
          </>
        )}
        {bindKind === 'jump-beat' && (
          <Field name="目标对白">
            <select value={beatId} onChange={(event) => setBeatId(event.currentTarget.value)}>
              {beats.map((b, idx) => (
                <option key={b.id} value={b.id}>
                  #{idx + 1} {b.speaker || '旁白'}：{b.text.slice(0, 14) || '空白'}
                </option>
              ))}
            </select>
          </Field>
        )}
        {bindKind === 'show-notice' && (
          <Field name="提示内容">
            <input
              value={noticeText}
              maxLength={300}
              onChange={(event) => setNoticeText(event.currentTarget.value)}
            />
          </Field>
        )}
        <button type="button" className="accent-soft" onClick={applyQuickBind}>
          生成逻辑连线
        </button>
      </fieldset>

      <button type="button" className="danger" onClick={onDelete}>
        删除热区
      </button>
    </section>
  );
}

export function NodeInspector({
  project,
  page,
  node,
  onReplace,
  onDelete,
}: {
  project: Project;
  page: Page;
  node: InteractionNode;
  onReplace: (next: InteractionNode) => void;
  onDelete: () => void;
}) {
  const variables = project.variables ?? [];
  const hotspots = page.hotspots ?? [];
  const beats = page.dialogue?.beats ?? [];
  const audioAssets = project.assets.filter((a) => a.kind === 'audio');

  return (
    <section>
      <h3>
        {node.kind === 'event'
          ? '事件方块'
          : node.kind === 'condition'
            ? '条件方块'
            : node.kind === 'action'
              ? '动作方块'
              : '跳转方块'}
      </h3>
      <Field name="自定义标签">
        <CommitInput
          value={node.label ?? ''}
          maxLength={120}
          onCommit={(label) => onReplace({ ...node, label: label || undefined })}
        />
      </Field>

      {node.kind === 'event' && (
        <>
          <Field name="触发类型">
            <select
              value={node.trigger.kind}
              onChange={(event) => {
                const kind = event.currentTarget.value as EventBlockTrigger['kind'];
                if (kind === 'page-enter') onReplace({ ...node, trigger: { kind: 'page-enter' } });
                else if (kind === 'timeline-marker' && page.markers[0])
                  onReplace({
                    ...node,
                    trigger: { kind: 'timeline-marker', markerId: page.markers[0].id },
                  });
                else if ((kind === 'hotspot-click' || kind === 'hotspot-hover') && hotspots[0])
                  onReplace({ ...node, trigger: { kind, hotspotId: hotspots[0].id } });
              }}
            >
              <option value="hotspot-click" disabled={!hotspots.length}>
                点击热区
              </option>
              <option value="hotspot-hover" disabled={!hotspots.length}>
                悬停热区
              </option>
              <option value="page-enter">进入页面</option>
              <option value="timeline-marker" disabled={!page.markers.length}>
                时间线标记
              </option>
            </select>
          </Field>
          {(node.trigger.kind === 'hotspot-click' || node.trigger.kind === 'hotspot-hover') && (
            <Field name="绑定热区">
              <select
                value={node.trigger.hotspotId}
                onChange={(event) =>
                  onReplace({
                    ...node,
                    trigger: {
                      kind: node.trigger.kind,
                      hotspotId: event.currentTarget.value,
                    } as EventBlockTrigger,
                  })
                }
              >
                {hotspots.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {node.trigger.kind === 'timeline-marker' && (
            <Field name="绑定标记">
              <select
                value={node.trigger.markerId}
                onChange={(event) =>
                  onReplace({
                    ...node,
                    trigger: { kind: 'timeline-marker', markerId: event.currentTarget.value },
                  })
                }
              >
                {page.markers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.at.toFixed(1)}s)
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}

      {node.kind === 'condition' && (
        <ConditionFields
          definitions={variables}
          value={node.condition}
          allowRemove={false}
          onChange={(condition) => {
            if (condition) onReplace({ ...node, condition });
          }}
        />
      )}

      {node.kind === 'action' && (
        <>
          <Field name="每次阅读仅触发一次">
            <input
              type="checkbox"
              checked={node.once === true}
              onChange={(event) => onReplace({ ...node, once: event.currentTarget.checked })}
            />
          </Field>
          <Field name="动作类型">
            <select
              value={node.action.kind}
              onChange={(event) => {
                const kind = event.currentTarget.value as ActionBlockOp['kind'];
                if (kind === 'mutate-variable' && variables[0])
                  onReplace({
                    ...node,
                    action: {
                      kind: 'mutate-variable',
                      mutation: {
                        variableId: variables[0].id,
                        op: 'set',
                        value: variables[0].initialValue,
                      },
                    },
                  });
                else if (kind === 'set-layer-visible' && page.layers[0])
                  onReplace({
                    ...node,
                    action: { kind: 'set-layer-visible', layerId: page.layers[0].id, mode: 'show' },
                  });
                else if (kind === 'play-sfx' && audioAssets[0])
                  onReplace({
                    ...node,
                    action: { kind: 'play-sfx', assetId: audioAssets[0].id, volumeDb: 0 },
                  });
                else if (kind === 'set-global-audio')
                  onReplace({
                    ...node,
                    action: { kind: 'set-global-audio', channel: 'bgm', cueId: null },
                  });
                else if (kind === 'jump-beat' && beats[0])
                  onReplace({ ...node, action: { kind: 'jump-beat', beatId: beats[0].id } });
                else if (kind === 'show-notice')
                  onReplace({ ...node, action: { kind: 'show-notice', message: '已触发交互' } });
              }}
            >
              <option value="mutate-variable" disabled={!variables.length}>
                修改隐藏变量
              </option>
              <option value="set-layer-visible" disabled={!page.layers.length}>
                切换图层显隐
              </option>
              <option value="play-sfx" disabled={!audioAssets.length}>
                播放单次音效
              </option>
              <option value="set-global-audio">切换全局音频</option>
              <option value="jump-beat" disabled={!beats.length}>
                跳转对白节拍
              </option>
              <option value="show-notice">显示读者提示条</option>
            </select>
          </Field>
          {node.action.kind === 'mutate-variable' && (
            <MutationFields
              definitions={variables}
              value={node.action.mutation}
              onChange={(mutation) =>
                onReplace({ ...node, action: { kind: 'mutate-variable', mutation } })
              }
            />
          )}
          {node.action.kind === 'set-layer-visible' && (
            <>
              <Field name="目标图层">
                <select
                  value={node.action.layerId}
                  onChange={(event) =>
                    onReplace({
                      ...node,
                      action: {
                        kind: 'set-layer-visible',
                        layerId: event.currentTarget.value,
                        mode: node.action.kind === 'set-layer-visible' ? node.action.mode : 'show',
                      },
                    })
                  }
                >
                  {page.layers.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field name="显隐模式">
                <select
                  value={node.action.mode}
                  onChange={(event) =>
                    onReplace({
                      ...node,
                      action: {
                        kind: 'set-layer-visible',
                        layerId:
                          node.action.kind === 'set-layer-visible' ? node.action.layerId : '',
                        mode: event.currentTarget.value as 'show' | 'hide' | 'toggle',
                      },
                    })
                  }
                >
                  <option value="show">显示</option>
                  <option value="hide">隐藏</option>
                  <option value="toggle">切换显隐</option>
                </select>
              </Field>
            </>
          )}
          {node.action.kind === 'play-sfx' && (
            <>
              <Field name="音效素材">
                <AssetSelect
                  assets={project.assets}
                  kind="audio"
                  value={node.action.assetId}
                  onChange={(assetId) => {
                    if (assetId && node.action.kind === 'play-sfx')
                      onReplace({ ...node, action: { ...node.action, assetId } });
                  }}
                />
              </Field>
              <Field name="增益 dB">
                <CommitInput
                  type="number"
                  required
                  min={-60}
                  max={MAX_AUDIO_GAIN_DB}
                  step={0.5}
                  value={node.action.volumeDb ?? 0}
                  onCommit={(value) => {
                    if (node.action.kind === 'play-sfx')
                      onReplace({ ...node, action: { ...node.action, volumeDb: Number(value) } });
                  }}
                />
              </Field>
            </>
          )}
          {node.action.kind === 'set-global-audio' && (
            <>
              <Field name="音频通道">
                <select
                  value={node.action.channel}
                  onChange={(event) => {
                    const channel = event.currentTarget.value as 'bgm' | 'ambience';
                    onReplace({
                      ...node,
                      action: { kind: 'set-global-audio', channel, cueId: null },
                    });
                  }}
                >
                  <option value="bgm">BGM</option>
                  <option value="ambience">环境音</option>
                </select>
              </Field>
              <Field name="目标音频卡">
                <select
                  value={node.action.cueId ?? ''}
                  onChange={(event) => {
                    if (node.action.kind === 'set-global-audio')
                      onReplace({
                        ...node,
                        action: {
                          ...node.action,
                          cueId: event.currentTarget.value || null,
                        },
                      });
                  }}
                >
                  <option value="">淡出停止通道</option>
                  {project.audioCues
                    .filter(
                      (c) =>
                        c.channel ===
                        (node.action.kind === 'set-global-audio' ? node.action.channel : 'bgm'),
                    )
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </Field>
            </>
          )}
          {node.action.kind === 'jump-beat' && (
            <Field name="目标对白节拍">
              <select
                value={node.action.beatId}
                onChange={(event) =>
                  onReplace({
                    ...node,
                    action: { kind: 'jump-beat', beatId: event.currentTarget.value },
                  })
                }
              >
                {beats.map((b, idx) => (
                  <option key={b.id} value={b.id}>
                    #{idx + 1} {b.speaker || '旁白'}：{b.text.slice(0, 14) || '空白'}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {node.action.kind === 'show-notice' && (
            <Field name="提示文案">
              <CommitInput
                value={node.action.message}
                required
                maxLength={300}
                onCommit={(message) =>
                  onReplace({ ...node, action: { kind: 'show-notice', message } })
                }
              />
            </Field>
          )}
        </>
      )}

      {node.kind === 'navigate' && (
        <>
          <Field name="跳转方式">
            <select
              value={node.target.kind}
              onChange={(event) => {
                const kind = event.currentTarget.value as NavigateBlockTarget['kind'];
                if (kind === 'exit' && page.exits[0])
                  onReplace({ ...node, target: { kind: 'exit', exitId: page.exits[0].id } });
                else if (kind === 'page' && project.pages[0])
                  onReplace({ ...node, target: { kind: 'page', pageId: project.pages[0].id } });
              }}
            >
              <option value="exit" disabled={!page.exits.length}>
                走页面出口
              </option>
              <option value="page">直达目标页面</option>
            </select>
          </Field>
          {node.target.kind === 'exit' ? (
            <Field name="页面出口">
              <select
                value={node.target.exitId}
                onChange={(event) =>
                  onReplace({
                    ...node,
                    target: { kind: 'exit', exitId: event.currentTarget.value },
                  })
                }
              >
                {page.exits.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.label || '继续'}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field name="目标页面">
              <select
                value={node.target.pageId}
                onChange={(event) =>
                  onReplace({
                    ...node,
                    target: { kind: 'page', pageId: event.currentTarget.value },
                  })
                }
              >
                {project.pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}

      <button type="button" className="danger" onClick={onDelete}>
        删除节点
      </button>
    </section>
  );
}
