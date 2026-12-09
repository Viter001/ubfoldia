/**
 * Single source of truth for every workbench shortcut, its default binding,
 * scope, editability and input policy. The settings UI and the real key
 * handlers both read this module so labels, matching and persistence cannot
 * drift apart.
 */

export type ShortcutScope =
  | 'global'
  | 'mode:flow'
  | 'mode:page'
  | 'mode:preview'
  | 'panel:flow-canvas'
  | 'panel:page-canvas'
  | 'panel:page-timeline'
  | 'panel:effect-controls';

export type ShortcutId =
  | 'global.new'
  | 'global.open'
  | 'global.save'
  | 'global.undo'
  | 'global.redo'
  | 'flow.move'
  | 'canvas.fit'
  | 'canvas.actual'
  | 'canvas.zoomIn'
  | 'canvas.zoomOut'
  | 'canvas.hand'
  | 'canvas.pivot'
  | 'page.tool.select'
  | 'page.tool.track-select'
  | 'page.tool.track-select-current'
  | 'page.tool.razor'
  | 'page.tool.slip'
  | 'page.tool.crop'
  | 'page.tool.zoom'
  | 'page.tool.text'
  | 'page.tool.pen'
  | 'page.tool.path-shape'
  | 'canvas.home'
  | 'canvas.end'
  | 'canvas.move'
  | 'canvas.cancel'
  | 'canvas.cropConfirm'
  | 'page.play'
  | 'page.stop'
  | 'timeline.copy'
  | 'timeline.cut'
  | 'timeline.paste'
  | 'timeline.marker'
  | 'timeline.splitAudio'
  | 'timeline.delete'
  | 'timeline.home'
  | 'timeline.end'
  | 'timeline.step'
  | 'timeline.nudge'
  | 'effects.delete'
  | 'effects.move'
  | 'effects.cancel'
  | 'preview.exit';

export type ShortcutAction = {
  id: ShortcutId;
  group: string;
  label: string;
  condition: string;
  scope: ShortcutScope;
  focusScope?: ShortcutScope;
  editable: boolean;
  defaults: readonly string[];
  allowInInput: boolean;
};

const GROUP_GLOBAL = '工作台通用';
const GROUP_FLOW = '流程编排';
const GROUP_CANVAS = '页面画布';
const GROUP_TOOLS = '页面工具';
const GROUP_TIMELINE = '页内时间线与播放';
const GROUP_EFFECTS = '效果控件';
const GROUP_PREVIEW = '阅读预览';

/**
 * Read-only arrow families are declared as every concrete key they answer to,
 * including the Shift variants. Reverse lookup and display therefore need no
 * extra special cases; the settings UI can group the base arrows and annotate
 * the Shift step from the same list.
 */
const ARROW_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const;
const SHIFT_ARROW_KEYS = [
  'Shift+ArrowLeft',
  'Shift+ArrowRight',
  'Shift+ArrowUp',
  'Shift+ArrowDown',
] as const;
const HORIZONTAL_ARROW_KEYS = ['ArrowLeft', 'ArrowRight'] as const;
const SHIFT_HORIZONTAL_ARROW_KEYS = ['Shift+ArrowLeft', 'Shift+ArrowRight'] as const;
const NUDGE_ARROW_KEYS = ['Alt+ArrowLeft', 'Alt+ArrowRight'] as const;
const SHIFT_NUDGE_ARROW_KEYS = ['Alt+Shift+ArrowLeft', 'Alt+Shift+ArrowRight'] as const;

const DEFINITIONS: readonly ShortcutAction[] = [
  {
    id: 'global.new',
    group: GROUP_GLOBAL,
    label: '新建工程',
    condition: '工作台中未打开模态弹窗、未进入预览，且未输入文本。',
    scope: 'global',
    editable: true,
    defaults: ['Ctrl+N'],
    allowInInput: false,
  },
  {
    id: 'global.open',
    group: GROUP_GLOBAL,
    label: '打开工程',
    condition: '工作台中未打开模态弹窗、未进入预览，且未输入文本。',
    scope: 'global',
    editable: true,
    defaults: ['Ctrl+O'],
    allowInInput: false,
  },
  {
    id: 'global.save',
    group: GROUP_GLOBAL,
    label: '保存工程',
    condition: '已打开工程、无模态弹窗/预览；文本框聚焦时仍可保存',
    scope: 'global',
    editable: true,
    defaults: ['Ctrl+S'],
    allowInInput: true,
  },
  {
    id: 'global.undo',
    group: GROUP_GLOBAL,
    label: '撤销',
    condition: '已打开工程、非文本输入、无模态弹窗/预览',
    scope: 'global',
    editable: true,
    defaults: ['Ctrl+Z'],
    allowInInput: false,
  },
  {
    id: 'global.redo',
    group: GROUP_GLOBAL,
    label: '重做',
    condition: '已打开工程、非文本输入、无模态弹窗/预览',
    scope: 'global',
    editable: true,
    defaults: ['Ctrl+Shift+Z', 'Ctrl+Y'],
    allowInInput: false,
  },
  {
    id: 'flow.move',
    group: GROUP_FLOW,
    label: '移动选中页面卡片',
    condition: '流程卡片获焦。左右移动一列，上下移动 5 像素，Shift 上下移动 20 像素。',
    scope: 'panel:flow-canvas',
    editable: false,
    defaults: [...ARROW_KEYS, ...SHIFT_ARROW_KEYS],
    allowInInput: false,
  },
  {
    id: 'canvas.fit',
    group: GROUP_CANVAS,
    label: '适配画布',
    condition: '焦点在画布，非文本输入',
    scope: 'panel:page-canvas',
    editable: true,
    defaults: ['Ctrl+0'],
    allowInInput: false,
  },
  {
    id: 'canvas.actual',
    group: GROUP_CANVAS,
    label: '缩放到 100%',
    condition: '焦点在画布，非文本输入',
    scope: 'panel:page-canvas',
    editable: true,
    defaults: ['Ctrl+1'],
    allowInInput: false,
  },
  {
    id: 'canvas.zoomIn',
    group: GROUP_CANVAS,
    label: '放大画布',
    condition: '焦点在画布，非文本输入',
    scope: 'panel:page-canvas',
    editable: true,
    defaults: ['Ctrl+='],
    allowInInput: false,
  },
  {
    id: 'canvas.zoomOut',
    group: GROUP_CANVAS,
    label: '缩小画布',
    condition: '焦点在画布，非文本输入',
    scope: 'panel:page-canvas',
    editable: true,
    defaults: ['Ctrl+-'],
    allowInInput: false,
  },
  {
    id: 'page.tool.select',
    group: GROUP_TOOLS,
    label: '选择工具',
    condition: '页面编辑模式，非文本输入；恢复画布与时间线的默认操作',
    scope: 'mode:page',
    editable: true,
    defaults: ['V'],
    allowInInput: false,
  },
  {
    id: 'page.tool.track-select',
    group: GROUP_TOOLS,
    label: '向前选择轨道',
    condition: '页面编辑模式，非文本输入；在时间线点击取样全部轨道',
    scope: 'mode:page',
    editable: true,
    defaults: ['A'],
    allowInInput: false,
  },
  {
    id: 'page.tool.track-select-current',
    group: GROUP_TOOLS,
    label: '向前选择仅当前轨',
    condition: '页面编辑模式，非文本输入；在时间线点击取样指针所在轨道',
    scope: 'mode:page',
    editable: true,
    defaults: ['Shift+A'],
    allowInInput: false,
  },
  {
    id: 'page.tool.razor',
    group: GROUP_TOOLS,
    label: '剃刀工具',
    condition: '页面编辑模式，非文本输入；在时间线音频片段上点击剪开',
    scope: 'mode:page',
    editable: true,
    defaults: ['C'],
    allowInInput: false,
  },
  {
    id: 'page.tool.slip',
    group: GROUP_TOOLS,
    label: '外滑工具',
    condition: '页面编辑模式，非文本输入；在时间线音频片段上拖动起播偏移',
    scope: 'mode:page',
    editable: true,
    defaults: ['Y'],
    allowInInput: false,
  },
  {
    id: 'page.tool.crop',
    group: GROUP_TOOLS,
    label: '裁剪工具',
    condition: '页面编辑模式，非文本输入；选中可裁剪图片图层后在画布操作',
    scope: 'mode:page',
    editable: true,
    defaults: ['K'],
    allowInInput: false,
  },
  {
    // The page tool is available throughout the mode. When a timeline action
    // shares the binding, the focused panel gets priority (D-102).
    id: 'canvas.pivot',
    group: GROUP_TOOLS,
    label: '轴点编辑',
    condition: '页面编辑模式，非文本输入；选中可设锚点图层后在画布操作',
    scope: 'mode:page',
    focusScope: 'panel:page-canvas',
    editable: true,
    defaults: ['G'],
    allowInInput: false,
  },
  {
    id: 'canvas.hand',
    group: GROUP_TOOLS,
    label: '抓手平移',
    condition: '页面编辑模式，非文本输入；也可用鼠标中键平移',
    scope: 'mode:page',
    focusScope: 'panel:page-canvas',
    editable: true,
    defaults: ['H'],
    allowInInput: false,
  },
  {
    id: 'page.tool.zoom',
    group: GROUP_TOOLS,
    label: '缩放工具',
    condition: '页面编辑模式，非文本输入；画布单击放大，Alt 单击缩小，拖框放大',
    scope: 'mode:page',
    editable: true,
    defaults: ['Z'],
    allowInInput: false,
  },
  {
    id: 'page.tool.text',
    group: GROUP_TOOLS,
    label: '文字工具',
    condition: '页面编辑模式，非文本输入；在页面范围内点击新建文字图层',
    scope: 'mode:page',
    editable: true,
    defaults: ['T'],
    allowInInput: false,
  },
  {
    id: 'page.tool.pen',
    group: GROUP_TOOLS,
    label: '钢笔轨道工具',
    condition: '页面编辑模式，非文本输入；在画布点画、拖柄或插点编辑选中图层的运动轨道',
    scope: 'mode:page',
    editable: true,
    defaults: ['P'],
    allowInInput: false,
  },
  {
    id: 'page.tool.path-shape',
    group: GROUP_TOOLS,
    label: '形状轨道工具',
    condition: '页面编辑模式，非文本输入；在画布拖框生成椭圆、矩形或弧线运动轨道',
    scope: 'mode:page',
    editable: true,
    defaults: ['U'],
    allowInInput: false,
  },
  {
    id: 'canvas.home',
    group: GROUP_CANVAS,
    label: '播放头跳到页首',
    condition: '焦点在画布，非文本输入',
    scope: 'panel:page-canvas',
    editable: true,
    defaults: ['Home'],
    allowInInput: false,
  },
  {
    id: 'canvas.end',
    group: GROUP_CANVAS,
    label: '播放头跳到页尾',
    condition: '焦点在画布，非文本输入',
    scope: 'panel:page-canvas',
    editable: true,
    defaults: ['End'],
    allowInInput: false,
  },
  {
    id: 'canvas.move',
    group: GROUP_CANVAS,
    label: '微调选中图层位置',
    condition: '画布中选中可见、未锁定的图层。每次移动 1 像素，Shift 移动 10 像素。',
    scope: 'panel:page-canvas',
    editable: false,
    defaults: [...ARROW_KEYS, ...SHIFT_ARROW_KEYS],
    allowInInput: false,
  },
  {
    id: 'canvas.cancel',
    group: GROUP_CANVAS,
    label: '退出子模式 / 取消选中',
    condition: '按裁剪→锚点→抓手→取消选中逐级退出',
    scope: 'panel:page-canvas',
    editable: false,
    defaults: ['Escape'],
    allowInInput: false,
  },
  {
    id: 'canvas.cropConfirm',
    group: GROUP_CANVAS,
    label: '确认裁剪',
    condition: '裁剪态下焦点在画布',
    scope: 'panel:page-canvas',
    editable: false,
    defaults: ['Enter'],
    allowInInput: false,
  },
  {
    id: 'page.play',
    group: GROUP_TIMELINE,
    label: '播放 / 暂停',
    condition: '页面编辑主窗与拆出副窗共用；保留按钮/菜单/弹窗原生空格语义',
    scope: 'mode:page',
    editable: true,
    defaults: ['Space'],
    allowInInput: false,
  },
  {
    id: 'page.stop',
    group: GROUP_TIMELINE,
    label: '停止播放',
    condition: '页内播放进行中',
    scope: 'mode:page',
    editable: false,
    defaults: ['Escape'],
    allowInInput: false,
  },
  {
    id: 'timeline.copy',
    group: GROUP_TIMELINE,
    label: '复制片段',
    condition: '焦点在时间线，非文本输入（需有选中片段）',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['Ctrl+C'],
    allowInInput: false,
  },
  {
    id: 'timeline.cut',
    group: GROUP_TIMELINE,
    label: '剪切片段',
    condition: '焦点在时间线，非文本输入（需有选中片段）',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['Ctrl+X'],
    allowInInput: false,
  },
  {
    id: 'timeline.paste',
    group: GROUP_TIMELINE,
    label: '粘贴片段',
    condition: '焦点在时间线，非文本输入',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['Ctrl+V'],
    allowInInput: false,
  },
  {
    id: 'timeline.marker',
    group: GROUP_TIMELINE,
    label: '在播放头添加标记',
    condition: '焦点在时间线，非文本输入',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['M'],
    allowInInput: false,
  },
  {
    id: 'timeline.splitAudio',
    group: GROUP_TIMELINE,
    label: '在播放头处剪开音频',
    condition: '时间线已选中可剪开的音频片段',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['Ctrl+K'],
    allowInInput: false,
  },
  {
    id: 'timeline.delete',
    group: GROUP_TIMELINE,
    label: '删除选中片段',
    condition: '焦点在时间线，非文本输入且有选中片段',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['Delete', 'Backspace'],
    allowInInput: false,
  },
  {
    id: 'timeline.home',
    group: GROUP_TIMELINE,
    label: '播放头跳到页首',
    condition: '焦点在时间线，非文本输入',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['Home'],
    allowInInput: false,
  },
  {
    id: 'timeline.end',
    group: GROUP_TIMELINE,
    label: '播放头跳到页尾',
    condition: '焦点在时间线，非文本输入',
    scope: 'panel:page-timeline',
    editable: true,
    defaults: ['End'],
    allowInInput: false,
  },
  {
    id: 'timeline.step',
    group: GROUP_TIMELINE,
    label: '播放头步进',
    condition: '时间线获焦且未输入文本。每次步进 0.1 秒，Shift 步进 1 秒。',
    scope: 'panel:page-timeline',
    editable: false,
    defaults: [...HORIZONTAL_ARROW_KEYS, ...SHIFT_HORIZONTAL_ARROW_KEYS],
    allowInInput: false,
  },
  {
    id: 'timeline.nudge',
    group: GROUP_TIMELINE,
    label: '微调选中片段位置',
    condition: '时间线中选中片段。每次移动 0.1 秒，Shift 移动 1 秒。',
    scope: 'panel:page-timeline',
    editable: false,
    defaults: [...NUDGE_ARROW_KEYS, ...SHIFT_NUDGE_ARROW_KEYS],
    allowInInput: false,
  },
  {
    id: 'effects.delete',
    group: GROUP_EFFECTS,
    label: '删除选中关键帧',
    condition: '焦点在效果控件，非文本输入且已选中关键帧',
    scope: 'panel:effect-controls',
    editable: true,
    defaults: ['Delete', 'Backspace'],
    allowInInput: false,
  },
  {
    id: 'effects.move',
    group: GROUP_EFFECTS,
    label: '移动选中关键帧',
    condition: '效果控件中选中关键帧。每次移动 0.01 秒，Shift 移动 0.1 秒。',
    scope: 'panel:effect-controls',
    editable: false,
    defaults: [...HORIZONTAL_ARROW_KEYS, ...SHIFT_HORIZONTAL_ARROW_KEYS],
    allowInInput: false,
  },
  {
    id: 'effects.cancel',
    group: GROUP_EFFECTS,
    label: '关闭菜单 / 清空关键帧选择',
    condition: '焦点在效果控件',
    scope: 'panel:effect-controls',
    editable: false,
    defaults: ['Escape'],
    allowInInput: false,
  },
  {
    id: 'preview.exit',
    group: GROUP_PREVIEW,
    label: '退出阅读预览',
    condition: '阅读预览中且离开确认弹窗未打开（当前仅此一项，后续随播放器扩展）',
    scope: 'mode:preview',
    editable: false,
    defaults: ['Escape'],
    allowInInput: false,
  },
];

export const shortcuts: readonly ShortcutAction[] = Object.freeze(
  DEFINITIONS.map((action) =>
    Object.freeze({
      ...action,
      defaults: Object.freeze([...action.defaults]),
    }),
  ),
);

export const SHORTCUT_STORAGE_KEY = 'ubfoldia.shortcuts';
export const SHORTCUT_STORAGE_VERSION_KEY = 'ubfoldia.shortcuts.version';
/**
 * v2 adds the page-tool action ids, moves the pivot default from A to G and
 * keeps the old hand/pivot ids and their focus precedence. v1 data is migrated once on
 * read and immediately rewritten with this version.
 */
export const SHORTCUT_STORAGE_VERSION = '2';
const SHORTCUT_STORAGE_VERSION_V1 = '1';

type Binding = string | null;
type ShortcutStorage = Pick<Storage, 'getItem' | 'setItem'>;

export type ShortcutSnapshot = {
  readonly revision: number;
};

const actionById = new Map<ShortcutId, ShortcutAction>(
  shortcuts.map((action) => [action.id, action]),
);

/**
 * Frozen view of the v1 registry: every action that existed before M1.2B, with
 * its v1 default slots. Only canvas.pivot's default differs from the current
 * registry (A in v1, G in v2); the new page.tool.* ids are deliberately absent
 * so a v1 payload can never override them by name.
 */
const LEGACY_V1_DEFAULTS = new Map<ShortcutId, readonly Binding[]>(
  shortcuts
    .filter((action) => !action.id.startsWith('page.tool.'))
    .map(
      (action) =>
        [action.id, action.id === 'canvas.pivot' ? ['A'] : action.defaults] as [
          ShortcutId,
          readonly Binding[],
        ],
    ),
);

const SCOPE_PARENT: Record<ShortcutScope, ShortcutScope | null> = {
  global: null,
  'mode:flow': 'global',
  'mode:page': 'global',
  'mode:preview': 'global',
  'panel:flow-canvas': 'mode:flow',
  'panel:page-canvas': 'mode:page',
  'panel:page-timeline': 'mode:page',
  'panel:effect-controls': 'mode:page',
};

/**
 * Page-tool ids added after the v2 migration. Their defaults must yield to an
 * older explicit remap (v1 or an already stored v2 override) instead of the
 * sanitizer dropping that working custom binding.
 */
const NEW_MOTION_TOOL_IDS = new Set<ShortcutId>(['page.tool.pen', 'page.tool.path-shape']);

let overrides: Map<ShortcutId, Binding[]> | null = null;
let snapshot: ShortcutSnapshot = Object.freeze({ revision: 0 });
const listeners = new Set<() => void>();

function defaultStorage(): ShortcutStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sameBindings(left: readonly Binding[], right: readonly Binding[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameOverrides(
  left: Map<ShortcutId, Binding[]>,
  right: Map<ShortcutId, Binding[]>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [id, slots] of left) {
    const other = right.get(id);
    if (!other || !sameBindings(slots, other)) return false;
  }
  return true;
}

function shareBinding(left: readonly Binding[], right: readonly Binding[]): boolean {
  const keys = new Set<string>();
  for (const value of left) if (value !== null) keys.add(value);
  if (!keys.size) return false;
  return right.some((value) => value !== null && keys.has(value));
}

function isAncestorScope(ancestor: ShortcutScope, scope: ShortcutScope): boolean {
  let current = SCOPE_PARENT[scope];
  while (current) {
    if (current === ancestor) return true;
    current = SCOPE_PARENT[current];
  }
  return false;
}

function actionsConflict(first: ShortcutAction, second: ShortcutAction): boolean {
  const left = first.focusScope ?? first.scope;
  const right = second.focusScope ?? second.scope;
  return left === right || isAncestorScope(left, right) || isAncestorScope(right, left);
}

function currentSlots(action: ShortcutAction): Binding[] {
  ensureLoaded();
  const override = overrides?.get(action.id);
  return override ? [...override] : [...action.defaults];
}

function setOverride(
  target: Map<ShortcutId, Binding[]>,
  action: ShortcutAction,
  slots: Binding[],
): void {
  if (sameBindings(slots, action.defaults)) target.delete(action.id);
  else target.set(action.id, slots);
}

function persist(map: Map<ShortcutId, Binding[]>): void {
  const storage = defaultStorage();
  if (!storage) return;
  const payload: Record<string, Binding[]> = {};
  for (const [id, slots] of map) payload[id] = slots.slice();
  try {
    storage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(payload));
    storage.setItem(SHORTCUT_STORAGE_VERSION_KEY, SHORTCUT_STORAGE_VERSION);
  } catch {
    // A blocked or full localStorage must never break in-session shortcuts.
  }
}

function ownersFor(action: ShortcutAction, desired: readonly Binding[]): ShortcutId[] {
  const owners: ShortcutId[] = [];
  for (const other of shortcuts) {
    if (other.id === action.id) continue;
    if (!actionsConflict(action, other)) continue;
    if (shareBinding(desired, currentSlots(other))) owners.push(other.id);
  }
  return owners;
}

/**
 * Persisted data is untrusted: drop malformed entries, readonly entries and
 * overrides that collide after the whole override set is applied. Iterating
 * until stable keeps unrelated valid diffs when one stored action is bad.
 */
function sanitizeOverrides(source: Map<ShortcutId, Binding[]>): Map<ShortcutId, Binding[]> {
  const result = new Map(source);
  let changed = true;
  while (changed) {
    changed = false;
    const drop = new Set<ShortcutId>();
    for (const id of result.keys()) {
      if (drop.has(id)) continue;
      const action = actionById.get(id);
      if (!action) {
        drop.add(id);
        continue;
      }
      const slots = result.get(id);
      if (!slots) continue;
      for (const other of shortcuts) {
        if (other.id === id) continue;
        if (!actionsConflict(action, other)) continue;
        const otherSlots = result.get(other.id) ?? other.defaults;
        if (!shareBinding(slots, otherSlots)) continue;
        drop.add(id);
        if (result.has(other.id)) drop.add(other.id);
      }
    }
    if (drop.size) {
      for (const id of drop) result.delete(id);
      changed = true;
    }
  }
  return result;
}

function shieldNewMotionToolDefaults(result: Map<ShortcutId, Binding[]>): void {
  for (const action of shortcuts) {
    if (!NEW_MOTION_TOOL_IDS.has(action.id)) continue;
    if (result.has(action.id)) continue;
    const shielded = shortcuts.some((other) => {
      if (other.id === action.id) return false;
      if (!actionsConflict(action, other)) return false;
      return shareBinding(action.defaults, result.get(other.id) ?? other.defaults);
    });
    if (shielded)
      result.set(
        action.id,
        action.defaults.map(() => null),
      );
  }
}

function parseCurrentOverrides(parsed: Record<string, unknown>): Map<ShortcutId, Binding[]> {
  const result = new Map<ShortcutId, Binding[]>();
  for (const action of shortcuts) {
    if (!action.editable) continue;
    if (!Object.prototype.hasOwnProperty.call(parsed, action.id)) continue;
    const desired = prepareDesired(action, parsed[action.id]);
    if (!desired) continue;
    if (sameBindings(desired, action.defaults)) continue;
    result.set(action.id, desired);
  }
  // An older working remap of P/U keeps its key; the new default is stored as
  // explicitly unbound so the settings table shows the real state and the
  // mouse entry still works. Non-conflicting tools keep inheriting their new
  // defaults without any stored diff.
  shieldNewMotionToolDefaults(result);
  return sanitizeOverrides(result);
}

/**
 * One-time v1 -> v2 conversion.
 *
 * Rules (D-102):
 * - explicit v1 remaps and unbindings survive unchanged;
 * - canvas.pivot's old default A was not a customization, so an untouched or
 *   default-equal pivot moves to the new G default;
 * - an old explicit binding wins over a new tool default: the new action is
 *   stored as explicitly unbound so the settings table shows the real binding
 *   while the mouse and a later rebind still work;
 * - keys of untouched old defaults also shield a colliding new default, so the
 *   migration never silently takes a working historical key.
 */
function migrateV1Overrides(parsed: Record<string, unknown>): Map<ShortcutId, Binding[]> {
  const legacy = new Map<ShortcutId, Binding[]>();
  for (const [id, defaults] of LEGACY_V1_DEFAULTS) {
    const action = actionById.get(id);
    if (!action || !action.editable) continue;
    if (!Object.prototype.hasOwnProperty.call(parsed, id)) continue;
    const desired = prepareSlots(parsed[id], defaults.length);
    if (!desired) continue;
    // A stored value equal to its v1 default is not a customization. For
    // canvas.pivot this deliberately turns a stored A into the new G default.
    if (sameBindings(desired, defaults)) continue;
    legacy.set(id, desired);
  }

  const migrated = new Map(legacy);
  for (const action of shortcuts) {
    if (action.group !== GROUP_TOOLS || legacy.has(action.id)) continue;
    // Evaluate ownership by focus. A marker can share G with the canvas pivot;
    // only a binding that can intercept the same focused action displaces it.
    const shielded = shortcuts.some((previous) => {
      if (previous.id === action.id || !LEGACY_V1_DEFAULTS.has(previous.id)) return false;
      if (!actionsConflict(action, previous)) return false;
      return shareBinding(action.defaults, migrated.get(previous.id) ?? previous.defaults);
    });
    if (shielded)
      migrated.set(
        action.id,
        action.defaults.map(() => null),
      );
  }

  const cleaned = sanitizeOverrides(migrated);
  for (const [id, bindings] of [...cleaned.entries()]) {
    const action = actionById.get(id);
    if (action && sameBindings(bindings, action.defaults)) cleaned.delete(id);
  }
  return cleaned;
}

function loadOverrides(): Map<ShortcutId, Binding[]> {
  const storage = defaultStorage();
  if (!storage) return new Map();
  let version: string | null;
  let raw: string | null;
  try {
    version = storage.getItem(SHORTCUT_STORAGE_VERSION_KEY);
    raw = storage.getItem(SHORTCUT_STORAGE_KEY);
  } catch {
    return new Map();
  }
  if (!raw) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Map();
  }
  if (!isPlainRecord(parsed)) return new Map();

  if (version === SHORTCUT_STORAGE_VERSION) return parseCurrentOverrides(parsed);
  if (version !== SHORTCUT_STORAGE_VERSION_V1) return new Map();

  const migrated = migrateV1Overrides(parsed);
  // Persist the converted payload with the v2 marker so the next boot reads it
  // losslessly instead of re-applying v1 default rules to the same data.
  persist(migrated);
  return migrated;
}

function ensureLoaded(): void {
  if (overrides !== null) return;
  overrides = loadOverrides();
}

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A broken subscriber must not prevent the remaining subscribers.
    }
  }
}

function commit(next: Map<ShortcutId, Binding[]>): void {
  ensureLoaded();
  const current = overrides ?? new Map<ShortcutId, Binding[]>();
  if (sameOverrides(current, next)) return;
  overrides = next;
  snapshot = Object.freeze({ revision: snapshot.revision + 1 });
  persist(next);
  notify();
}

export function getBindings(id: string): readonly (string | null)[] {
  const action = actionById.get(id as ShortcutId);
  if (!action) return [];
  return currentSlots(action);
}

export function subscribeShortcuts(listener: () => void): () => void {
  ensureLoaded();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getShortcutSnapshot(): ShortcutSnapshot {
  ensureLoaded();
  return snapshot;
}

export function resetAllShortcuts(): void {
  ensureLoaded();
  const hadOverrides = (overrides?.size ?? 0) > 0;
  overrides = new Map<ShortcutId, Binding[]>();
  persist(overrides);
  if (!hadOverrides) return;
  snapshot = Object.freeze({ revision: snapshot.revision + 1 });
  notify();
}

const EDITING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

type NodeLike = {
  nodeType?: number;
  tagName?: string;
  nodeName?: string;
  isContentEditable?: boolean;
  contentEditable?: string;
  parentElement?: NodeLike | null;
  parentNode?: NodeLike | null;
  host?: NodeLike | null;
  getAttribute?: (name: string) => string | null;
};

function isEditingHost(node: NodeLike): boolean {
  const tag = (node.tagName ?? node.nodeName ?? '').toUpperCase();
  if (EDITING_TAGS.has(tag)) return true;
  if (node.isContentEditable === true) return true;
  const editable = node.contentEditable;
  if (editable === '' || editable === 'true' || editable === 'plaintext-only') return true;
  if (typeof node.getAttribute === 'function') {
    let attribute: string | null = null;
    try {
      attribute = node.getAttribute('contenteditable');
    } catch {
      attribute = null;
    }
    if (attribute === '' || attribute === 'true' || attribute === 'plaintext-only') return true;
  }
  return false;
}

/**
 * Text inputs, selects and contenteditable hosts (including descendants and
 * nodes from a detached/other window) suppress shortcuts unless the action is
 * explicitly marked allowInInput. Structural checks avoid instanceof and keep
 * this safe in tests, portals and the detached timeline window.
 */
export function isShortcutInput(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  let node = target as unknown as NodeLike;
  if (node.nodeType === 3) {
    node = (node.parentElement ?? node.parentNode ?? null) as NodeLike;
  }
  for (let depth = 0; node && depth < 100; depth += 1) {
    if (isEditingHost(node)) return true;
    const next = (node.parentElement ?? node.parentNode ?? node.host ?? null) as NodeLike | null;
    if (!next || next === node) break;
    node = next;
  }
  return false;
}

export type ShortcutEventLike = {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
  nativeEvent?: ShortcutEventLike;
};

const NAMED_KEYS = new Map<string, string>([
  ['escape', 'Escape'],
  ['esc', 'Escape'],
  ['enter', 'Enter'],
  ['return', 'Enter'],
  ['backspace', 'Backspace'],
  ['delete', 'Delete'],
  ['del', 'Delete'],
  ['tab', 'Tab'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['insert', 'Insert'],
  ['space', 'Space'],
  ['spacebar', 'Space'],
  ['arrowleft', 'ArrowLeft'],
  ['arrowright', 'ArrowRight'],
  ['arrowup', 'ArrowUp'],
  ['arrowdown', 'ArrowDown'],
]);

const NAMED_CODES = new Set([
  'Escape',
  'Enter',
  'Backspace',
  'Delete',
  'Tab',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
  'Space',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

const RESERVED_BINDINGS = new Set([
  'Escape',
  'Tab',
  'Alt+F4',
  'Alt+Tab',
  'Ctrl+Escape',
  'Ctrl+Shift+Escape',
  'Ctrl+Alt+Delete',
  'Ctrl+Space',
]);

function functionKey(value: string): string | null {
  const match = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(value);
  return match ? 'F' + match[1] : null;
}

function isPrintablePunctuation(value: string): boolean {
  if (value.length !== 1) return false;
  const code = value.charCodeAt(0);
  return code >= 33 && code <= 126;
}

function canonicalMainKey(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  const named = NAMED_KEYS.get(raw.toLowerCase());
  if (named) return named;
  if (/^[a-zA-Z]$/.test(raw)) return raw.toUpperCase();
  if (/^[0-9]$/.test(raw)) return raw;
  if (raw === '=' || raw === '+' || raw.toLowerCase() === 'plus' || raw.toLowerCase() === 'equal')
    return '=';
  if (raw === '-' || raw.toLowerCase() === 'minus') return '-';
  if (/^[A-Z]{2,}$/.test(raw)) return null;
  const fn = functionKey(raw);
  if (fn) return fn;
  if (isPrintablePunctuation(raw)) return raw;
  return null;
}

function keyFromEvent(key: string, code: string): string | null {
  if (key === 'Process' || key === 'Dead') return null;
  if (code === 'Space' || key === ' ' || key === 'Spacebar' || key === 'Space') return 'Space';

  const named = NAMED_KEYS.get(key.toLowerCase()) ?? (NAMED_CODES.has(code) ? code : null);
  if (named) return named;

  if (/^Key[A-Z]$/.test(code) && !/^[a-zA-Z]$/.test(key)) return code.slice(3);
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  if (/^Digit[0-9]$/.test(code) && !/^[0-9]$/.test(key)) return code.slice(5);
  if (key === '=' || key === '+') return '=';
  if (key === '-' || code === 'Minus') return '-';
  if (code === 'Equal') return '=';
  const fn = functionKey(key);
  if (fn) return fn;
  if (isPrintablePunctuation(key)) return key;
  return null;
}

function formatBinding(ctrl: boolean, alt: boolean, shift: boolean, main: string): string {
  const parts: string[] = [];
  if (ctrl) parts.push('Ctrl');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  parts.push(main);
  return parts.join('+');
}

function canonicalBinding(value: string): string | null {
  if (typeof value !== 'string') return null;
  let rest = value.trim();
  if (!rest) return null;
  let ctrl = false;
  let alt = false;
  let shift = false;
  for (;;) {
    const match = /^(Ctrl|Control|Meta|Cmd|Command|Alt|Option|Shift)\+/i.exec(rest);
    if (!match) break;
    const modifier = match[1].toLowerCase();
    if (
      modifier === 'ctrl' ||
      modifier === 'control' ||
      modifier === 'meta' ||
      modifier === 'cmd' ||
      modifier === 'command'
    ) {
      ctrl = true;
    } else if (modifier === 'alt' || modifier === 'option') {
      alt = true;
    } else if (modifier === 'shift') {
      shift = true;
    }
    rest = rest.slice(match[0].length);
    if (!rest) return null;
  }
  const main = canonicalMainKey(rest);
  if (!main) return null;
  return formatBinding(ctrl, alt, main === '=' && ctrl && !alt ? false : shift, main);
}

function composing(event: ShortcutEventLike | null | undefined): boolean {
  if (!event) return false;
  if (event.isComposing === true || event.keyCode === 229) return true;
  return event.nativeEvent ? composing(event.nativeEvent) : false;
}

function sourceEvent(event: ShortcutEventLike | null | undefined): ShortcutEventLike | null {
  if (!event || typeof event !== 'object') return null;
  const native = event.nativeEvent;
  return native && typeof native === 'object' ? native : event;
}

/**
 * Canonical binding for a key event: modifiers are ordered Ctrl, Alt, Shift,
 * Meta is folded into Ctrl (cross-platform parity) and the key is derived from
 * event.key with an event.code fallback for IME and layout edge cases.
 */
export function normalizeKey(event: ShortcutEventLike | null | undefined): string | null {
  if (composing(event)) return null;
  const source = sourceEvent(event);
  if (!source) return null;
  const key = typeof source.key === 'string' ? source.key : '';
  const code = typeof source.code === 'string' ? source.code : '';
  const main = keyFromEvent(key, code);
  if (!main) return null;
  const ctrl = source.ctrlKey === true || source.metaKey === true;
  const alt = source.altKey === true;
  let shift = source.shiftKey === true;
  if (source.shiftKey === undefined && /^[A-Z]$/.test(key)) shift = true;
  // Ctrl+= must also answer Ctrl++ on layouts where plus needs Shift.
  if (main === '=' && ctrl && !alt) shift = false;
  return formatBinding(ctrl, alt, shift, main);
}

export function isBindable(binding: string): boolean {
  const canonical = canonicalBinding(binding);
  if (!canonical) return false;
  // Escape is the recording cancel key and Tab is reserved for focus moves;
  // their chords stay off limits too, not just the bare key.
  const main = canonicalMainKey(canonical.slice(canonical.lastIndexOf('+') + 1)) ?? canonical;
  if (main === 'Escape' || main === 'Tab') return false;
  if (main === 'F4' && canonical.split('+').includes('Alt')) return false;
  return !RESERVED_BINDINGS.has(canonical);
}

// Timeline clips use role=button for selection and deliberately share the playback shortcut.
export function ownsNativeSpace(target: EventTarget | null | undefined): boolean {
  const element = target as Element | null;
  return Boolean(
    isShortcutInput(target) ||
    element?.closest?.(
      'button, [role="button"]:not(.timeline-clip), a[href], summary, [role="menu"], [role="menubar"], [role="listbox"], [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
    ),
  );
}

function eventPrevented(event: ShortcutEventLike | null | undefined): boolean {
  if (!event) return false;
  if (event.defaultPrevented === true) return true;
  return event.nativeEvent ? eventPrevented(event.nativeEvent) : false;
}

function canRunInInput(binding: string): boolean {
  if (binding.startsWith('Ctrl+') || binding.startsWith('Alt+') || binding.includes('+Alt+'))
    return true;
  const main = binding.slice(binding.lastIndexOf('+') + 1);
  return functionKey(main) !== null;
}

/**
 * True only when the action is currently bound to this key event, the event
 * has not been consumed, and the focused target may receive the command.
 * React synthetic events are accepted through nativeEvent.
 */
export function matchesShortcut(id: string, event: ShortcutEventLike): boolean {
  const action = actionById.get(id as ShortcutId);
  if (!action) return false;
  if (!event || typeof event !== 'object') return false;
  if (eventPrevented(event)) return false;
  const key = normalizeKey(event);
  if (!key) return false;
  if (!getBindings(id).includes(key)) return false;
  const target = event.target ?? event.nativeEvent?.target;
  if (key === 'Space' && ownsNativeSpace(target)) return false;
  if ((!action.allowInInput || !canRunInInput(key)) && isShortcutInput(target)) return false;
  return true;
}

function displayModifier(raw: string): string {
  switch (raw.toLowerCase()) {
    case 'control':
    case 'ctrl':
      return 'Ctrl';
    case 'option':
    case 'alt':
      return 'Alt';
    case 'cmd':
    case 'command':
    case 'meta':
      return 'Meta';
    default:
      return 'Shift';
  }
}

const DISPLAY_KEYS = new Map<string, string>([
  ['ArrowLeft', '←'],
  ['ArrowRight', '→'],
  ['ArrowUp', '↑'],
  ['ArrowDown', '↓'],
  ['Escape', 'Esc'],
]);

export function displayKey(binding: string): string {
  if (typeof binding !== 'string' || !binding) return '';
  let rest = binding;
  const parts: string[] = [];
  for (;;) {
    const match = /^(Ctrl|Control|Alt|Option|Shift|Meta|Cmd|Command)\+/i.exec(rest);
    if (!match) break;
    parts.push(displayModifier(match[1]));
    rest = rest.slice(match[0].length);
  }
  const canonical = canonicalMainKey(rest) ?? rest;
  parts.push(DISPLAY_KEYS.get(canonical) ?? canonical);
  return parts.join('+');
}

function prepareSlots(value: unknown, length: number): Binding[] | null {
  if (!Array.isArray(value) || value.length !== length) return null;
  const result: Binding[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (entry === null) {
      result.push(null);
      continue;
    }
    if (typeof entry !== 'string') return null;
    const canonical = canonicalBinding(entry);
    if (!canonical || !isBindable(canonical)) return null;
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    result.push(canonical);
  }
  return result;
}

function prepareDesired(action: ShortcutAction, value: unknown): Binding[] | null {
  return prepareSlots(value, action.defaults.length);
}

export function conflictsFor(id: string, desired: readonly (string | null)[]): readonly string[] {
  const action = actionById.get(id as ShortcutId);
  if (!action || !action.editable) return [];
  const wanted = prepareDesired(action, desired);
  if (!wanted) return [];
  const owners = ownersFor(action, wanted);
  return Object.freeze(owners);
}

export function applyBindings(
  id: string,
  desired: readonly (string | null)[],
  replace = false,
): boolean {
  const action = actionById.get(id as ShortcutId);
  if (!action || !action.editable) return false;
  const wanted = prepareDesired(action, desired);
  if (!wanted) return false;
  const owners = ownersFor(action, wanted);
  if (owners.length) {
    if (!replace) return false;
    const blocked = owners.some((ownerId) => actionById.get(ownerId)?.editable !== true);
    if (blocked) return false;
  }
  ensureLoaded();
  const next = new Map<ShortcutId, Binding[]>(overrides ?? []);
  if (owners.length) {
    const wantedKeys = new Set(wanted.filter((value): value is string => value !== null));
    for (const ownerId of owners) {
      const owner = actionById.get(ownerId);
      if (!owner) continue;
      const slots = [...(next.get(ownerId) ?? owner.defaults)];
      let touched = false;
      for (let slot = 0; slot < slots.length; slot += 1) {
        const value = slots[slot];
        if (value !== null && wantedKeys.has(value)) {
          slots[slot] = null;
          touched = true;
        }
      }
      if (touched) setOverride(next, owner, slots);
    }
  }
  setOverride(next, action, wanted);
  commit(next);
  return true;
}
