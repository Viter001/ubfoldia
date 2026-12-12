import type {
  ActionBlockOp,
  ConditionExpr,
  EventBlockTrigger,
  Hotspot,
  Page,
  VariableDef,
  VariableMutation,
  VariableValue,
} from './project';

export const MAX_GRAPH_STEPS = 64;
export const MAX_ENTRY_REDIRECTS = 8;

export type InteractionSession = {
  variables: Record<string, VariableValue>;
  triggeredOnce: Set<string>;
  layerVisibility: Record<string, boolean>;
  trace: Array<{ at: number; summary: string }>;
};

export function createInteractionSession(
  definitions: readonly VariableDef[] = [],
): InteractionSession {
  return {
    variables: Object.fromEntries(definitions.map((item) => [item.id, item.initialValue])),
    triggeredOnce: new Set(),
    layerVisibility: {},
    trace: [],
  };
}

export function traceInteraction(session: InteractionSession, summary: string): InteractionSession {
  return {
    ...session,
    trace: [...session.trace.slice(-49), { at: (session.trace.at(-1)?.at ?? 0) + 1, summary }],
  };
}

export function testCondition(
  condition: ConditionExpr | undefined,
  session: InteractionSession,
): boolean {
  if (!condition) return true;
  const matches = condition.rules.map(({ variableId, op, value }) => {
    if (!Object.hasOwn(session.variables, variableId)) return false;
    const actual = session.variables[variableId];
    if (op === 'eq') return actual === value;
    if (op === 'neq') return actual !== value;
    if (typeof actual !== 'number' || typeof value !== 'number') return false;
    switch (op) {
      case 'gt':
        return actual > value;
      case 'gte':
        return actual >= value;
      case 'lt':
        return actual < value;
      case 'lte':
        return actual <= value;
    }
  });
  return condition.match === 'all' ? matches.every(Boolean) : matches.some(Boolean);
}

export function coerceVariableValue(
  definition: VariableDef,
  value: unknown,
): VariableValue | undefined {
  if (definition.type === 'number' && typeof value === 'number' && Number.isFinite(value))
    return Math.max(definition.min ?? -Infinity, Math.min(definition.max ?? Infinity, value));
  if (definition.type === 'boolean' && typeof value === 'boolean') return value;
  if (
    definition.type === 'enum' &&
    typeof value === 'string' &&
    definition.options?.includes(value)
  )
    return value;
}

export function changeVariable(
  session: InteractionSession,
  definition: VariableDef,
  value: unknown,
): InteractionSession {
  const next = coerceVariableValue(definition, value);
  if (next === undefined || next === session.variables[definition.id]) return session;
  return traceInteraction(
    { ...session, variables: { ...session.variables, [definition.id]: next } },
    '变量「' + definition.name + '」→ ' + String(next),
  );
}

export function applyMutations(
  original: InteractionSession,
  definitions: readonly VariableDef[],
  mutations: readonly VariableMutation[] | undefined,
  owner: string,
): InteractionSession {
  let session = original;
  mutations?.forEach((mutation, index) => {
    const key = JSON.stringify([
      'mutation',
      mutation.onceKey ?? owner,
      mutation.onceKey === undefined ? index : null,
    ]);
    if (mutation.once && session.triggeredOnce.has(key)) return;
    const definition = definitions.find(({ id }) => id === mutation.variableId);
    if (!definition) return;
    const current = session.variables[definition.id];
    const value = mutation.value;
    let next: VariableValue | undefined;
    if (mutation.op === 'set') next = value;
    else if (mutation.op === 'toggle' && typeof current === 'boolean') next = !current;
    else if (
      (mutation.op === 'add' || mutation.op === 'sub') &&
      typeof current === 'number' &&
      typeof value === 'number'
    )
      next = mutation.op === 'add' ? current + value : current - value;
    if (coerceVariableValue(definition, next) === undefined) return;
    session = changeVariable(session, definition, next);
    if (mutation.once)
      session = { ...session, triggeredOnce: new Set([...session.triggeredOnce, key]) };
  });
  return session;
}

type Exit = Page['exits'][number];
export function visibleChoices(
  exits: readonly Exit[],
  session: InteractionSession,
): Array<{ exit: Exit; locked: boolean }> {
  return exits.flatMap((exit) => {
    const locked = !testCondition(exit.condition, session);
    return locked && exit.whenLocked !== 'disable' ? [] : [{ exit, locked }];
  });
}

export function resolveNavigation(
  pages: readonly Page[],
  definitions: readonly VariableDef[],
  original: InteractionSession,
  from: string | null,
  destination: string | Exit,
): { pageId: string | null; session: InteractionSession; notice?: string } {
  const exit = typeof destination === 'string' ? undefined : destination;
  if (exit && (!exit.target || !testCondition(exit.condition, original)))
    return { pageId: null, session: original };
  let id = typeof destination === 'string' ? destination : destination.target;
  const tentative = exit
    ? applyMutations(original, definitions, exit.effects, JSON.stringify(['exit', from, exit.id]))
    : original;
  const visited = new Set<string>();
  let notice = '暂不满足进入条件';
  for (let redirects = 0; id && redirects <= MAX_ENTRY_REDIRECTS; redirects++) {
    const page = pages.find((candidate) => candidate.id === id);
    if (!page || visited.has(id)) break;
    visited.add(id);
    const guard = page.entryGuard;
    if (!guard || testCondition(guard.condition, tentative))
      return { pageId: id, session: { ...tentative, layerVisibility: {} } };
    if (guard.onFail === 'block') {
      notice = guard.blockedHint || notice;
      if (from === null)
        return {
          pageId: id,
          session: traceInteraction(
            { ...tentative, layerVisibility: {} },
            '首次进入「' + page.name + '」：' + notice,
          ),
        };
      break;
    }
    id = guard.fallbackPageId ?? null;
  }
  if (
    from === null &&
    typeof destination === 'string' &&
    pages.some((page) => page.id === destination)
  )
    return {
      pageId: destination,
      session: traceInteraction(
        { ...original, layerVisibility: {} },
        '首次进入时页面门禁重定向未完成',
      ),
    };
  return { pageId: null, session: traceInteraction(original, notice), notice };
}

export function nextDialogueBeat(
  page: Pick<Page, 'dialogue'>,
  session: InteractionSession,
  after = -1,
): number {
  return (
    page.dialogue?.beats.findIndex(
      (beat, index) => index > after && testCondition(beat.condition, session),
    ) ?? -1
  );
}

function sameTrigger(left: EventBlockTrigger, right: EventBlockTrigger): boolean {
  if (left.kind === 'page-enter') return right.kind === left.kind;
  if (left.kind === 'timeline-marker')
    return right.kind === left.kind && right.markerId === left.markerId;
  return right.kind === left.kind && right.hotspotId === left.hotspotId;
}

export type RuntimeEffect = Exclude<
  ActionBlockOp,
  { kind: 'mutate-variable' | 'set-layer-visible' }
>;

export function pointInPolygon(
  point: { x: number; y: number },
  polygon: ReadonlyArray<{ x: number; y: number }>,
): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersects =
      yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function hotspotIsActive(
  hotspot: Hotspot,
  session: InteractionSession,
  layerIsVisible: (id: string) => boolean,
): boolean {
  if (hotspot.enabled === false) return false;
  if (!testCondition(hotspot.visibleCondition, session)) return false;
  if (hotspot.kind === 'layer') {
    if (!hotspot.targetLayerId) return false;
    return session.layerVisibility[hotspot.targetLayerId] ?? layerIsVisible(hotspot.targetLayerId);
  }
  return true;
}

export function hasUsableChoice(choices: ReturnType<typeof visibleChoices>): boolean {
  return choices.some(({ exit, locked }) => !!exit.target && !locked);
}

/** Only currently reachable hotspots and pending marker events can keep a dead end open. */
export function hasInteractiveProgress(
  page: Page,
  session: InteractionSession,
  layerIsVisible: (id: string) => boolean = () => true,
  options: { elapsed?: number; hotspotsBlocked?: boolean } = {},
): boolean {
  const graph = page.interactionGraph;
  if (!graph?.nodes.length) return false;
  const activeHotspotIds = new Set(
    (page.hotspots ?? [])
      .filter((hotspot) => hotspotIsActive(hotspot, session, layerIsVisible))
      .map((hotspot) => hotspot.id),
  );
  const startIds = graph.nodes
    .filter((node) => {
      if (node.kind !== 'event') return false;
      if (node.trigger.kind === 'hotspot-click' || node.trigger.kind === 'hotspot-hover')
        return !options.hotspotsBlocked && activeHotspotIds.has(node.trigger.hotspotId);
      if (node.trigger.kind !== 'timeline-marker') return false;
      const { markerId } = node.trigger;
      return page.markers.some(
        (marker) => marker.id === markerId && marker.at > (options.elapsed ?? -Infinity) + 0.001,
      );
    })
    .map((node) => node.id);
  if (!startIds.length) return false;
  const visited = new Set<string>();
  const queue = [...startIds];
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (visited.has(id)) continue;
    visited.add(id);
    const node = byId.get(id);
    if (!node) continue;
    if (node.kind === 'navigate') return true;
    if (
      node.kind === 'action' &&
      (node.action.kind === 'mutate-variable' ||
        node.action.kind === 'set-layer-visible' ||
        node.action.kind === 'jump-beat')
    )
      return true;
    for (const edge of graph.edges) {
      if (edge.source === id && !visited.has(edge.target)) queue.push(edge.target);
    }
  }
  return false;
}

export function runInteractionEvent(
  pages: readonly Page[],
  definitions: readonly VariableDef[],
  page: Page,
  original: InteractionSession,
  trigger: EventBlockTrigger,
  layerIsVisible: (id: string) => boolean,
): {
  session: InteractionSession;
  effects: RuntimeEffect[];
  pageId: string | null;
  notice?: string;
} {
  const graph = page.interactionGraph;
  const effects: RuntimeEffect[] = [];
  if (!graph?.nodes.length) return { session: original, effects, pageId: null };
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const queue = graph.nodes
    .filter((node) => node.kind === 'event' && sameTrigger(node.trigger, trigger))
    .map(({ id }) => id);
  let session = queue.length ? traceInteraction(original, triggerSummary(page, trigger)) : original;
  let notice: string | undefined;
  for (let index = 0; index < queue.length && index < MAX_GRAPH_STEPS; index++) {
    const node = nodes.get(queue[index]);
    if (!node) continue;
    let handle = 'out';
    if (node.kind === 'condition')
      handle = testCondition(node.condition, session) ? 'true' : 'false';
    if (node.kind === 'action') {
      const key = JSON.stringify(['action', page.id, node.id]);
      if (!node.once || !session.triggeredOnce.has(key)) {
        const action = node.action;
        const markOnce = () => {
          if (node.once)
            session = { ...session, triggeredOnce: new Set([...session.triggeredOnce, key]) };
        };
        if (action.kind === 'mutate-variable') {
          markOnce();
          session = applyMutations(session, definitions, [action.mutation], key);
        } else if (action.kind === 'set-layer-visible') {
          markOnce();
          const visible = session.layerVisibility[action.layerId] ?? layerIsVisible(action.layerId);
          const next = action.mode === 'toggle' ? !visible : action.mode === 'show';
          session = traceInteraction(
            { ...session, layerVisibility: { ...session.layerVisibility, [action.layerId]: next } },
            (next ? '显示图层「' : '隐藏图层「') +
              (page.layers.find(({ id }) => id === action.layerId)?.name ?? action.layerId) +
              '」',
          );
        } else if (action.kind === 'jump-beat') {
          const beat = page.dialogue?.beats.find(({ id }) => id === action.beatId);
          if (beat && testCondition(beat.condition, session)) {
            markOnce();
            effects.push(action);
            session = traceInteraction(
              session,
              '打开对白「' + (beat.speaker || beat.text.slice(0, 16)) + '」',
            );
          }
        } else {
          markOnce();
          effects.push(action);
          const summary =
            action.kind === 'show-notice'
              ? action.message
              : action.kind === 'play-sfx'
                ? '播放音效'
                : '切换全局音频';
          session = traceInteraction(session, summary);
        }
      }
    }
    if (node.kind === 'navigate') {
      const target = node.target;
      const destination =
        target.kind === 'page' ? target.pageId : page.exits.find(({ id }) => id === target.exitId);
      if (!destination) continue;
      const result = resolveNavigation(pages, definitions, session, page.id, destination);
      session = result.session;
      if (result.pageId) return { ...result, effects };
      notice = result.notice ?? notice;
    }
    const pending = queue.slice(index + 1);
    for (const edge of graph.edges) {
      if (
        edge.source === node.id &&
        edge.sourceHandle === handle &&
        !pending.includes(edge.target)
      ) {
        queue.push(edge.target);
        pending.push(edge.target);
      }
    }
  }
  if (queue.length > MAX_GRAPH_STEPS) session = traceInteraction(session, '交互执行达到 64 步上限');
  return { session, effects, pageId: null, notice };
}

function triggerSummary(page: Page, trigger: EventBlockTrigger): string {
  if (trigger.kind === 'page-enter') return '进入「' + page.name + '」';
  if (trigger.kind === 'timeline-marker')
    return (
      '播放到标记「' +
      (page.markers.find(({ id }) => id === trigger.markerId)?.label ?? trigger.markerId) +
      '」'
    );
  const name = page.hotspots?.find(({ id }) => id === trigger.hotspotId)?.name ?? trigger.hotspotId;
  return (trigger.kind === 'hotspot-click' ? '点击热区「' : '悬停热区「') + name + '」';
}

export function conditionSummary(
  condition: ConditionExpr,
  definitions: readonly VariableDef[],
): string {
  const symbols = { eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' };
  return condition.rules
    .map(
      ({ variableId, op, value }) =>
        (definitions.find(({ id }) => id === variableId)?.name ?? variableId) +
        ' ' +
        symbols[op] +
        ' ' +
        (typeof value === 'boolean' ? (value ? '是' : '否') : String(value)),
    )
    .join(condition.match === 'all' ? ' 且 ' : ' 或 ');
}
