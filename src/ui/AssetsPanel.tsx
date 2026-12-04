import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { Asset, AssetBin, Command, Project } from '../core/project';
import {
  binAncestors,
  buildAssetUsageMap,
  canMoveBin,
  browseAssets,
  filterAssets,
} from '../core/assets-model';
import {
  ASSET_MIME,
  ASSETS_MIME,
  IMAGE_MIME,
  AUDIO_MIME,
  clearActiveDragAsset,
  setActiveDragAsset,
} from './asset-drag';
import { assetURL } from './api';
import { AssetImportProgress, type ImportProgressProps } from './AssetImportProgress';

type Props = ImportProgressProps & {
  project: Project;
  missing: string[];
  playingId: string | null;
  onToggle: (id: string) => void;
  onImport: (bin: string | null) => void;
  onImportFolder: (bin: string | null) => void;
  onCleanupAssets?: () => void;
  onAddImage: (id: string) => void;
  onAddAudio: (id: string) => void;
  onCommand: (c: Command) => void;
  onJumpPage: (id: string) => void;
  /**
   * 「素材处理」中的素材库禁音频试听与动态插入；默认按页面编辑处理。
   */
  context?: 'page' | 'studio';
  /** 仅图片：切到素材处理并按 sourceDocId 打开/新建处理稿。 */
  onSendToStudio?: (id: string) => void;
  /** 仅图片：用系统默认图片程序打开源文件并开启热刷新。 */
  onOpenExternal?: (id: string) => void;
};
const prefKey = 'ubfoldia.assets.view.v1';
const sorts = { order: '导入顺序', name: '名称', kind: '类型', metric: '规格' } as const;
const filters = {
  all: '全部',
  image: '图片',
  audio: '音频',
  unused: '未引用',
  missing: '缺失',
} as const;
type Pref = { viewMode: 'list' | 'grid'; sortBy: keyof typeof sorts; sortDir: 'asc' | 'desc' };
function preferences(): Pref {
  const defaults: Pref = { viewMode: 'list', sortBy: 'order', sortDir: 'asc' };
  try {
    const p = JSON.parse(localStorage.getItem(prefKey) || 'null');
    if (
      p &&
      ['list', 'grid'].includes(p.viewMode) &&
      Object.hasOwn(sorts, p.sortBy) &&
      ['asc', 'desc'].includes(p.sortDir)
    )
      return p;
  } catch {
    /* Local preferences are optional. */
  }
  return defaults;
}
function metric(a: Asset) {
  if (a.kind === 'image') return (a.width ?? 0) + '×' + (a.height ?? 0);
  const tenths = Math.round((a.duration ?? 0) * 10);
  return (
    Math.floor(tenths / 600) +
    ':' +
    String(Math.floor((tenths % 600) / 10)).padStart(2, '0') +
    '.' +
    (tenths % 10)
  );
}

type Action =
  | { kind: 'menu' | 'rename' | 'move' | 'delete' | 'refs'; id: string; ids: string[] }
  | { kind: 'new'; parent: string | null };
export function AssetsPanel(p: Props) {
  const { project, onCommand } = p,
    bins = project.assetBins;
  const studio = p.context === 'studio';
  const [pref, setPref] = useState(preferences),
    [active, setActive] = useState<string | null>(null),
    [query, setQuery] = useState('');
  const [filter, setFilter] = useState<keyof typeof filters>('all'),
    [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]),
    [action, setAction] = useState<Action | null>(null),
    [draft, setDraft] = useState('');
  const [hover, setHover] = useState<{ id: string | null; valid: boolean } | null>(null);
  const anchor = useRef(''),
    body = useRef<HTMLDivElement>(null),
    sourceBin = useRef<string | null>(null);
  const activeId = bins.some((b) => b.id === active) ? active : null;
  const usage = useMemo(() => buildAssetUsageMap(project), [project]);
  const binMap = useMemo(() => new Map(bins.map((b) => [b.id, b])), [bins]);
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const asset of project.assets) {
      let bin = asset.binId ? binMap.get(asset.binId) : undefined;
      while (bin) {
        result.set(bin.id, (result.get(bin.id) ?? 0) + 1);
        bin = bin.parentId ? binMap.get(bin.parentId) : undefined;
      }
    }
    return result;
  }, [binMap, project.assets]);
  const assetMap = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);
  const missing = useMemo(() => new Set(p.missing), [p.missing]);
  const {
    globalScope: global,
    bins: visibleBins,
    assets,
  } = useMemo(
    () =>
      browseAssets({
        bins,
        assets: project.assets,
        activeBinId: activeId,
        search: query,
        kindFilter: filter,
        sortBy: pref.sortBy,
        sortDir: pref.sortDir,
        usage,
        missing,
      }),
    [bins, project.assets, activeId, query, filter, pref.sortBy, pref.sortDir, usage, missing],
  );
  const filterCounts = useMemo(() => {
    const options = {
      assets: project.assets,
      activeBinId: activeId,
      search: query,
      usage,
      missing,
    };
    const count = (kindFilter: keyof typeof filters) =>
      filterAssets({ ...options, kindFilter }).length;
    return {
      all: count('all'),
      image: count('image'),
      audio: count('audio'),
      unused: count('unused'),
      missing: count('missing'),
    };
  }, [project.assets, activeId, query, usage, missing]);
  useEffect(() => {
    document.addEventListener('drop', clearActiveDragAsset, true);
    return () => {
      document.removeEventListener('drop', clearActiveDragAsset, true);
      clearActiveDragAsset();
    };
  }, []);
  const children = global ? [] : visibleBins;
  const order = [...children.map((b) => b.id), ...assets.map((a) => a.id)];
  const item =
    action && action.kind !== 'new'
      ? (binMap.get(action.id) ?? assetMap.get(action.id))
      : undefined;
  const isBin = !!item && binMap.has(item.id);
  const ids = action && action.kind !== 'new' ? action.ids : [];
  const pages = new Map<string, string>();
  const cueRefs: Array<{ cueId: string; cueName: string; channel: string }> = [];
  const styles = new Map<string, string>();
  const interactionPages = new Map<string, string>();
  if (action?.kind === 'refs' || action?.kind === 'delete')
    for (const id of ids) {
      for (const page of usage.get(id)?.pages ?? []) pages.set(page.pageId, page.pageName);
      for (const style of usage.get(id)?.dialogueStyles ?? [])
        styles.set(style.styleId, style.styleName);
      for (const page of usage.get(id)?.interactionPages ?? [])
        interactionPages.set(page.pageId, page.pageName);
      for (const cue of usage.get(id)?.cues ?? [])
        if (!cueRefs.some((item) => item.cueId === cue.cueId)) cueRefs.push(cue);
    }
  const hasReferences =
    pages.size > 0 || cueRefs.length > 0 || styles.size > 0 || interactionPages.size > 0;
  useEffect(() => {
    try {
      localStorage.setItem(prefKey, JSON.stringify(pref));
    } catch {
      /* Preference storage may be unavailable. */
    }
  }, [pref]);
  useEffect(() => {
    setSelected([]);
    setAction(null);
    anchor.current = '';
  }, [activeId, filter, query]);
  function clear() {
    setQuery('');
    setFilter('all');
  }
  function enter(id: string | null) {
    clear();
    setActive(id);
    setAction(null);
    setSelected([]);
    setExpanded((old) => [...new Set([...old, ...binAncestors(bins, id).map((b) => b.id)])]);
  }
  function select(id: string, e: MouseEvent) {
    if (binMap.has(id)) {
      setSelected([id]);
      anchor.current = id;
      return;
    }
    if (e.shiftKey && order.includes(anchor.current)) {
      const a = order.indexOf(anchor.current),
        b = order.indexOf(id);
      setSelected(order.slice(Math.min(a, b), Math.max(a, b) + 1).filter((x) => assetMap.has(x)));
      return;
    }
    anchor.current = id;
    setSelected((old) =>
      e.ctrlKey || e.metaKey
        ? old.includes(id)
          ? old.filter((x) => x !== id)
          : [...old.filter((x) => assetMap.has(x)), id]
        : [id],
    );
  }
  function parentBin(id: string) {
    return binMap.get(id)?.parentId ?? assetMap.get(id)?.binId ?? null;
  }
  function open(kind: 'menu' | 'move' | 'rename' | 'delete' | 'refs', id: string) {
    const ids =
      assetMap.has(id) && selected.includes(id) ? selected.filter((x) => assetMap.has(x)) : [id];
    setSelected(ids);
    setAction({ kind, id, ids });
    if (kind === 'move') setDraft(parentBin(id) ?? '');
    else setDraft(kind === 'rename' ? ((binMap.get(id) ?? assetMap.get(id))?.name ?? '') : '');
  }
  function add(parent: string | null) {
    setDraft('');
    setAction({ kind: 'new', parent });
  }
  function activateItem(id: string) {
    const a = assetMap.get(id);
    if (!a) {
      enter(id);
      return;
    }
    if (missing.has(id) && p.playingId !== id) {
      setAction({ kind: 'refs', id, ids: [id] });
      return;
    }
    if (a.kind === 'audio') {
      // 素材处理不提供试听：音频只在页面编辑里参与时间线。
      if (!studio) p.onToggle(id);
      return;
    }
    p.onAddImage(id);
  }
  function submitName() {
    const name = draft.trim();
    if (!name || !action) return;
    if (action.kind === 'new') onCommand({ type: 'bin.add', name, parentId: action.parent });
    else if (action.kind === 'rename')
      onCommand(
        isBin
          ? { type: 'bin.patch', binId: action.id, patch: { name } }
          : { type: 'asset.patch', assetId: action.id, patch: { name } },
      );
    setAction(null);
  }
  function targetProps(id: string | null) {
    return {
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes(ASSETS_MIME)) return;
        e.preventDefault();
        e.stopPropagation();
        const valid = !sourceBin.current || canMoveBin(bins, sourceBin.current, id);
        e.dataTransfer.dropEffect = valid ? 'move' : 'none';
        if (hover?.id !== id || hover.valid !== valid) setHover({ id, valid });
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover(null);
      },
      onDrop: (e: DragEvent) => {
        const raw = e.dataTransfer.getData(ASSETS_MIME);
        if (!raw) return;
        e.preventDefault();
        e.stopPropagation();
        setHover(null);
        try {
          const data = JSON.parse(raw);
          if (data.binId) {
            if (canMoveBin(bins, data.binId, id))
              onCommand({ type: 'bin.patch', binId: data.binId, patch: { parentId: id } });
          } else if (Array.isArray(data.assetIds) && data.assetIds.length)
            onCommand({ type: 'asset.move', assetIds: data.assetIds, binId: id });
        } catch {
          /* Ignore foreign drag payloads. */
        }
      },
      'data-drop': hover?.id === id ? (hover.valid ? 'valid' : 'invalid') : undefined,
    };
  }
  function key(e: KeyboardEvent<HTMLDivElement>, id: string) {
    if (e.target !== e.currentTarget) return;
    const k = e.key;
    if (k === 'Escape' && !selected.length && !action) return;
    if (
      ![
        'ArrowDown',
        'ArrowUp',
        'ArrowLeft',
        'ArrowRight',
        'Enter',
        'F2',
        'Delete',
        'Backspace',
        'Escape',
      ].includes(k)
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    if (k === 'Escape') {
      setSelected([]);
      setAction(null);
      return;
    }
    if (k === 'Enter') {
      activateItem(id);
      return;
    }
    if (k === 'F2') {
      open('rename', id);
      return;
    }
    if (k === 'Delete' || k === 'Backspace') {
      open('delete', id);
      return;
    }
    const nodes = Array.from(
      body.current?.querySelectorAll<HTMLElement>('[data-library-item]') ?? [],
    );
    const pos = nodes.indexOf(e.currentTarget);
    let step = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : -1;
    if (pref.viewMode === 'grid' && (k === 'ArrowDown' || k === 'ArrowUp')) {
      const rect = e.currentTarget.getBoundingClientRect();
      const forward = k === 'ArrowDown';
      const candidates = nodes.filter((n) =>
        forward
          ? n.getBoundingClientRect().top > rect.top + 2
          : n.getBoundingClientRect().top < rect.top - 2,
      );
      candidates.sort((a, b) => {
        const ar = a.getBoundingClientRect(),
          br = b.getBoundingClientRect();
        return (
          Math.abs(ar.top - rect.top) - Math.abs(br.top - rect.top) ||
          Math.abs(ar.left - rect.left) - Math.abs(br.left - rect.left)
        );
      });
      if (candidates[0]) step = nodes.indexOf(candidates[0]) - pos;
    }
    const next = nodes[Math.max(0, Math.min(nodes.length - 1, pos + step))];
    next?.focus();
    if (next?.dataset.libraryItem) setSelected([next.dataset.libraryItem]);
  }
  function rowProps(id: string) {
    const bin = binMap.get(id),
      a = assetMap.get(id);
    return {
      tabIndex: 0,
      'data-library-item': id,
      'data-selected': selected.includes(id),
      draggable: action?.kind !== 'rename',
      onClick: (e: MouseEvent<HTMLDivElement>) => {
        select(id, e);
        e.currentTarget.focus();
      },
      onDoubleClick: () => activateItem(id),
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => key(e, id),
      onContextMenu: (e: MouseEvent) => {
        e.preventDefault();
        open('menu', id);
      },
      onDragStart: (e: DragEvent) => {
        clearActiveDragAsset();
        sourceBin.current = bin ? id : null;
        const group = selected.includes(id) ? selected.filter((x) => assetMap.has(x)) : [id];
        e.dataTransfer.effectAllowed = 'copyMove';
        e.dataTransfer.setData(
          ASSETS_MIME,
          JSON.stringify(bin ? { binId: id, assetIds: [] } : { assetIds: group }),
        );
        if (a && group.length === 1) {
          setActiveDragAsset(id);
          e.dataTransfer.setData(ASSET_MIME, id);
          e.dataTransfer.setData('text/plain', id);
          e.dataTransfer.setData(a.kind === 'image' ? IMAGE_MIME : AUDIO_MIME, id);
        }
      },
      onDragEnd: () => {
        clearActiveDragAsset();
        sourceBin.current = null;
        setHover(null);
      },
    };
  }
  function nameField(max: number) {
    return (
      <form
        className="asset-name-form"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          submitName();
        }}
      >
        <input
          autoFocus
          aria-label="名称"
          placeholder={max === 120 ? '素材箱名称' : '素材名称'}
          maxLength={max}
          value={draft}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') setAction(null);
          }}
        />
        <button disabled={!draft.trim()} aria-label="确认名称">
          ✓
        </button>
        <button type="button" aria-label="取消编辑" onClick={() => setAction(null)}>
          ×
        </button>
      </form>
    );
  }
  function more(id: string) {
    return (
      <button
        aria-label="更多操作"
        title="更多操作"
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          open('menu', id);
        }}
      >
        ⋯
      </button>
    );
  }
  function tree(parent: string | null, depth: number): React.ReactNode {
    return bins
      .filter((b) => b.parentId === parent)
      .map((b) => (
        <div key={b.id} className="assets-tree-node">
          <div {...targetProps(b.id)} style={{ paddingInlineStart: Math.min(depth, 5) * 8 }}>
            <button
              title="展开或折叠"
              aria-expanded={expanded.includes(b.id)}
              onClick={() =>
                setExpanded((old) =>
                  old.includes(b.id) ? old.filter((x) => x !== b.id) : [...old, b.id],
                )
              }
            >
              {expanded.includes(b.id) ? '▾' : '▸'}
            </button>
            <button data-current={activeId === b.id} onClick={() => enter(b.id)} title={b.name}>
              {b.name} ({binCount(b)})
            </button>
          </div>
          {expanded.includes(b.id) && tree(b.id, depth + 1)}
        </div>
      ));
  }
  function binCount(b: AssetBin) {
    return counts.get(b.id) ?? 0;
  }
  return (
    <section data-testid="assets-panel" aria-label="素材库" className="assets-panel">
      <div className="assets-toolbar">
        <input
          type="search"
          aria-label="搜索素材"
          placeholder="搜索素材…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          title="紧凑列表"
          aria-label="紧凑列表"
          aria-pressed={pref.viewMode === 'list'}
          onClick={() => setPref({ ...pref, viewMode: 'list' })}
        >
          ☰
        </button>
        <button
          title="缩略图网格"
          aria-label="缩略图网格"
          aria-pressed={pref.viewMode === 'grid'}
          onClick={() => setPref({ ...pref, viewMode: 'grid' })}
        >
          ▦
        </button>
        <select
          aria-label="排序方式"
          value={pref.sortBy}
          onChange={(e) => setPref({ ...pref, sortBy: e.target.value as Pref['sortBy'] })}
        >
          {Object.entries(sorts).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button
          title="切换排序方向"
          aria-label="切换排序方向"
          onClick={() => setPref({ ...pref, sortDir: pref.sortDir === 'asc' ? 'desc' : 'asc' })}
        >
          {pref.sortDir === 'asc' ? '↑' : '↓'}
        </button>
      </div>
      <div className="assets-filters">
        {Object.entries(filters).map(([v, label]) => (
          <button
            key={v}
            aria-label={label}
            aria-description={filterCounts[v as keyof typeof filters] + ' 个素材'}
            aria-pressed={filter === v}
            onClick={() => setFilter(v as typeof filter)}
          >
            {label}
            <small aria-hidden="true">{filterCounts[v as keyof typeof filters]}</small>
          </button>
        ))}
      </div>
      <div className="assets-tools">
        {(
          [
            ['＋', '新建素材箱', () => add(activeId), 'asset-bin-add'],
            ['↥', '导入图片与音频', () => p.onImport(activeId), 'asset-import'],
            ['▤', '导入素材文件夹', () => p.onImportFolder(activeId), 'asset-import-folder'],
            ['⌫', '清理未引用素材', p.onCleanupAssets, 'asset-cleanup'],
          ] as const
        ).map(
          ([icon, label, fn, test]) =>
            fn && (
              <button
                key={test}
                data-testid={test}
                disabled={p.importBusy}
                title={label}
                aria-label={
                  test === 'asset-import' || test === 'asset-import-folder' ? '＋ ' + label : label
                }
                onClick={fn}
              >
                {icon}
                <span>{label}</span>
              </button>
            ),
        )}
      </div>
      <AssetImportProgress {...p} />
      <div className="assets-browser">
        <nav className="assets-tree" aria-label="素材箱树">
          <button {...targetProps(null)} onClick={() => enter(null)}>
            全部素材 ({project.assets.length})
          </button>
          {tree(null, 0)}
        </nav>
        <div className="assets-main">
          <nav className="assets-crumbs" aria-label="素材箱路径">
            <button {...targetProps(null)} onClick={() => enter(null)}>
              全部素材
            </button>
            {binAncestors(bins, activeId).map((b) => (
              <button key={b.id} {...targetProps(b.id)} onClick={() => enter(b.id)}>
                › {b.name}
              </button>
            ))}
            <small>{order.length} 项</small>
          </nav>
          {global && (
            <button className="assets-scope" onClick={clear}>
              正在全库筛选 · 清除筛选
            </button>
          )}
          {action?.kind === 'new' && nameField(120)}
          {action && action.kind !== 'new' && action.kind !== 'rename' && item && (
            <div
              className="assets-actions"
              role="group"
              aria-label="素材操作"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setAction(null);
                }
              }}
            >
              <header>
                <strong>{ids.length > 1 ? '已选 ' + ids.length + ' 个素材' : item.name}</strong>
                <button aria-label="关闭操作" onClick={() => setAction(null)}>
                  ×
                </button>
              </header>
              {action.kind === 'menu' && (
                <>
                  <button
                    disabled={!isBin && studio && assetMap.get(item.id)?.kind === 'audio'}
                    onClick={() => {
                      setAction(null);
                      activateItem(item.id);
                    }}
                  >
                    {isBin
                      ? '打开'
                      : assetMap.get(item.id)?.kind === 'audio'
                        ? studio
                          ? '素材处理中不支持试听'
                          : p.playingId === item.id
                            ? '停止试听'
                            : '播放试听'
                        : studio
                          ? '放入当前处理稿'
                          : '添加到当前页'}
                  </button>
                  {isBin && <button onClick={() => add(item.id)}>新建子素材箱</button>}
                  {assetMap.get(item.id)?.kind === 'audio' && !studio && (
                    <button
                      disabled={missing.has(item.id)}
                      onClick={() => {
                        p.onAddAudio(item.id);
                        setAction(null);
                      }}
                    >
                      添加到当前播放头音轨
                    </button>
                  )}
                  {!isBin &&
                    assetMap.get(item.id)?.kind === 'image' &&
                    !missing.has(item.id) &&
                    p.onSendToStudio && (
                      <button
                        onClick={() => {
                          p.onSendToStudio?.(item.id);
                          setAction(null);
                        }}
                      >
                        送入素材处理
                      </button>
                    )}
                  {!isBin &&
                    assetMap.get(item.id)?.kind === 'image' &&
                    !missing.has(item.id) &&
                    p.onOpenExternal && (
                      <button
                        onClick={() => {
                          p.onOpenExternal?.(item.id);
                          setAction(null);
                        }}
                      >
                        在外部程序中编辑
                      </button>
                    )}
                  <button onClick={() => open('rename', item.id)}>重命名</button>
                  <button onClick={() => open('move', item.id)}>移动到素材箱</button>
                  {!isBin && <button onClick={() => open('refs', item.id)}>查看引用页面</button>}
                  <button onClick={() => open('delete', item.id)}>
                    {isBin ? '删除素材箱' : '移出素材库'}
                  </button>
                </>
              )}
              {action.kind === 'move' && (
                <>
                  <select
                    aria-label="目标素材箱"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  >
                    <option value="">全部素材</option>
                    {bins
                      .filter((b) => !isBin || canMoveBin(bins, item.id, b.id))
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {binAncestors(bins, b.id)
                            .map((x) => x.name)
                            .join(' / ')}
                        </option>
                      ))}
                  </select>
                  <button
                    onClick={() => {
                      if (ids.every((id) => parentBin(id) === (draft || null))) {
                        setAction(null);
                        return;
                      }
                      onCommand(
                        isBin
                          ? {
                              type: 'bin.patch',
                              binId: item.id,
                              patch: { parentId: draft || null },
                            }
                          : { type: 'asset.move', assetIds: ids, binId: draft || null },
                      );
                      setAction(null);
                    }}
                  >
                    确认移动
                  </button>
                </>
              )}
              {action.kind === 'refs' && !hasReferences && (
                <p>{missing.has(item.id) ? '素材缺失。' : ''}尚无页面或音频卡引用</p>
              )}
              {(action.kind === 'refs' || action.kind === 'delete') &&
                cueRefs.map((cue) => (
                  <p key={cue.cueId} className="assets-cue-ref">
                    正被全局音频卡「{cue.cueName}」使用
                  </p>
                ))}
              {(action.kind === 'refs' || action.kind === 'delete') &&
                [...styles].map(([id, name]) => (
                  <p key={id} className="assets-cue-ref">
                    正被阅读框样式「{name}」使用
                  </p>
                ))}
              {(action.kind === 'refs' || action.kind === 'delete') &&
                [...interactionPages].map(([id, name]) => (
                  <p key={id} className="assets-cue-ref">
                    正被页面「{name}」的对白或交互动作使用
                  </p>
                ))}
              {action.kind === 'delete' && (
                <>
                  {hasReferences ? (
                    <p>
                      所选素材正被以下页面或全局音频卡引用（含阅读框样式与交互配置），无法移出素材库。
                    </p>
                  ) : (
                    <>
                      <p>
                        {isBin
                          ? '删除此箱后，直属素材和子箱将移至父级。'
                          : '将所选素材移出工程，磁盘文件保留。'}
                      </p>
                      <button
                        onClick={() => {
                          onCommand(
                            isBin
                              ? { type: 'bin.delete', binId: item.id }
                              : { type: 'asset.delete', assetIds: ids },
                          );
                          setAction(null);
                          setSelected([]);
                        }}
                      >
                        确认{isBin ? '删除素材箱' : '移出素材库'}
                      </button>
                    </>
                  )}
                </>
              )}
              {[...pages].map(([id, name]) => (
                <button
                  key={id}
                  onClick={() => {
                    setAction(null);
                    p.onJumpPage(id);
                  }}
                >
                  跳往页面 · {name}
                </button>
              ))}
            </div>
          )}
          <div
            ref={body}
            className="assets-scroll"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setSelected([]);
                setAction(null);
              }
            }}
          >
            {children.map((b) => (
              <div
                key={b.id}
                className="assets-bin"
                data-bin-id={b.id}
                {...rowProps(b.id)}
                {...targetProps(b.id)}
              >
                <span aria-hidden>▸</span>
                {action?.kind === 'rename' && action.id === b.id ? (
                  nameField(120)
                ) : (
                  <strong title={b.name}>{b.name}</strong>
                )}
                <small>{binCount(b)}</small>
                {more(b.id)}
              </div>
            ))}
            <div
              className={'assets-items ' + pref.viewMode}
              onClick={(e) => {
                if (e.target === e.currentTarget) setSelected([]);
              }}
            >
              {assets.map((a) => (
                <div
                  key={a.id}
                  className="assets-item asset-item"
                  data-kind={a.kind}
                  data-asset-id={a.id}
                  {...rowProps(a.id)}
                >
                  <div className="assets-thumb">
                    {missing.has(a.id) ? (
                      '⚠'
                    ) : a.kind === 'audio' ? (
                      '♫'
                    ) : (
                      <img loading="lazy" draggable={false} src={assetURL(project, a.id)} alt="" />
                    )}
                  </div>
                  {action?.kind === 'rename' && action.id === a.id ? (
                    nameField(300)
                  ) : (
                    <strong title={a.relativePath ? a.name + ' · ' + a.relativePath : a.name}>
                      {a.name}
                    </strong>
                  )}
                  <small className="assets-metric">{metric(a)}</small>
                  <small
                    className="assets-badge"
                    title={missing.has(a.id) ? '素材缺失' : '页面／音频卡引用次数'}
                  >
                    {missing.has(a.id) ? '⚠ 缺失' : '用 ' + (usage.get(a.id)?.totalRefs ?? 0)}
                  </small>
                  <div className="assets-quick">
                    <button
                      disabled={missing.has(a.id) || (studio && a.kind === 'audio')}
                      aria-label={
                        a.kind === 'image'
                          ? studio
                            ? '放入当前处理稿'
                            : '添加到页面'
                          : studio
                            ? '素材处理中不支持试听'
                            : p.playingId === a.id
                              ? '停止试听'
                              : '试听'
                      }
                      title={
                        a.kind === 'image'
                          ? studio
                            ? '放入当前处理稿'
                            : '添加到页面'
                          : studio
                            ? '素材处理中不支持试听'
                            : p.playingId === a.id
                              ? '停止试听'
                              : '试听'
                      }
                      onDoubleClick={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        activateItem(a.id);
                      }}
                    >
                      {a.kind === 'image' ? '＋' : studio ? '♫' : p.playingId === a.id ? '■' : '▶'}
                    </button>
                    {more(a.id)}
                  </div>
                </div>
              ))}
            </div>
            {!order.length && (
              <p className="assets-empty">
                {query || filter !== 'all' ? (
                  <>
                    没有匹配的素材 <button onClick={clear}>清除筛选</button>
                  </>
                ) : activeId ? (
                  '此素材箱为空，可拖入素材或从上方导入。'
                ) : (
                  '素材库为空。使用上方按钮导入图片、音频或素材文件夹。'
                )}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
