import {
  forwardRef,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  type ReactNode,
} from 'react';
import type { Asset, Project } from '../core/project';
import type { StudioDocument, StudioDraft, StudioLayer, StudioTool } from '../core/studio-model';
import { StudioCanvas, type StudioCanvasHandle, type StudioToolOptions } from './StudioCanvas';
import { PsLayersList, type PsLayerBadge, type PsLayerItem } from './PsLayersList';
import { assetURL } from './api';
import {
  StudioLayerInspector,
  StudioField,
  StudioNumber,
  StudioTextInput,
} from './StudioLayerInspector';
import { useStudioHistory } from './useStudioHistory';
import { isShortcutInput } from './shortcuts';
import { hasWorkbenchModal } from './shortcut-routing';
import { dragAssetId } from './asset-drag';
import type { StudioAction, StudioPayload, StudioValue } from './api';
import './studio.css';

async function request<A extends StudioAction>(
  action: A,
  ...args: undefined extends StudioPayload<A>
    ? [payload?: StudioPayload<A>]
    : [payload: StudioPayload<A>]
): Promise<StudioValue<A>> {
  const res = await window.studio.invoke(action, ...args);
  if (!res.ok) throw Error(res.error);
  return res.value;
}
export interface StudioWorkspaceHandle {
  referencedAssets(): string[];
  newDoc(): void;
  sendImage(id: string): void;
  save(): Promise<boolean>;
  undo(): void;
  redo(): void;
  publish(): void;
  openExternal(): void;
}
export interface StudioWorkspaceProps {
  project: Project;
  missing: string[];
  active: boolean;
  onStatus: (s: { dirty: boolean; canUndo: boolean; canRedo: boolean }) => void;
  onError: (s: string) => void;
  renderAssets: (onAddImage: (id: string) => void) => ReactNode;
}
const toolDefs: [StudioTool, string, string, string][] = [
  ['select', '选择与变换', 'V', '↖'],
  ['rect-select', '矩形选区', 'M', '⬚'],
  ['lasso', '套索选区', 'L', '♧'],
  ['wand', '魔棒', 'W', '✧'],
  ['mask-erase', '蒙版擦除', 'E', '◐'],
  ['mask-restore', '蒙版还原', 'R', '◑'],
  ['paint', '补色画笔', 'B', '✎'],
  ['eraser', '像素橡皮', '', '◇'],
  ['eyedropper', '吸管', 'I', '⚗'],
  ['shape', '简易图形', 'U', '▱'],
  ['text', '静态文字', 'T', 'T'],
  ['crop', '画布裁剪', 'C', '⌗'],
];
function imageLayer(asset: Asset, width: number, height: number): StudioLayer {
  const w = asset.width || width,
    h = asset.height || height,
    scale = Math.min(1, width / w, height / h);
  return {
    id: crypto.randomUUID(),
    type: 'image',
    assetId: asset.id,
    name: asset.name,
    visible: true,
    locked: false,
    x: (width - w * scale) / 2,
    y: (height - h * scale) / 2,
    width: w * scale,
    height: h * scale,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blendMode: 'normal',
    adjustments: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
    hasMask: false,
    crop: null,
  };
}
function blank(name: string, width: number, height: number, background: string): StudioDraft {
  return {
    doc: {
      version: 1,
      id: crypto.randomUUID(),
      name,
      width,
      height,
      background,
      linkedAssetId: null,
      defaultTargetBinId: null,
      layers: [],
      updatedAt: new Date().toISOString(),
    },
    pixels: {},
  };
}
export const StudioWorkspace = forwardRef<StudioWorkspaceHandle, StudioWorkspaceProps>(
  function StudioWorkspace({ project, missing, active, onStatus, onError, renderAssets }, ref) {
    const history = useStudioHistory(),
      draft = history.draft,
      doc = draft?.doc;
    const [list, setList] = useState<{ id: string; name: string; updatedAt: string }[]>([]),
      [selected, setSelected] = useState<string | null>(null),
      [tab, setTab] = useState('处理稿'),
      [tool, setTool] = useState<StudioTool>('select');
    const [options, setOptions] = useState<StudioToolOptions>({
      size: 32,
      hardness: 0.8,
      opacity: 1,
      color: '#79533c',
      tolerance: 24,
      contiguous: true,
      feather: 1,
      instantWand: false,
      shape: 'rect',
      grid: false,
      snap: true,
      compare: false,
    });
    const [newForm, setNewForm] = useState<null | {
        name: string;
        width: number;
        height: number;
        background: string;
      }>(null),
      [deleteId, setDeleteId] = useState<string | null>(null),
      [guard, setGuard] = useState(false);
    const [publishMode, setPublishMode] = useState<null | 'new' | 'update' | 'layer' | 'selection'>(
        null,
      ),
      [name, setName] = useState(''),
      [trim, setTrim] = useState(false),
      [padding, setPadding] = useState(0),
      [dig, setDig] = useState(false);
    const [busy, setBusy] = useState(false),
      [notice, setNotice] = useState('');
    const locked = useRef(false),
      pending = useRef<null | (() => void)>(null),
      canvas = useRef<StudioCanvasHandle>(null);
    const events = useRef({ onError, onStatus });
    events.current = { onError, onStatus };
    const layer = doc?.layers.find((l) => l.id === selected);
    const refresh = async () => setList(await request('studio-list'));
    useEffect(() => {
      if (active) void refresh().catch((e) => events.current.onError(String(e)));
    }, [active, project.id]);
    const [hasSelection, setHasSelection] = useState(false);
    useLayoutEffect(() => {
      const report = () => {
        window.studio.reportStudioDirty?.(history.dirty);
        events.current.onStatus({
          dirty: history.dirty,
          canUndo: history.canUndo,
          canRedo: history.canRedo,
        });
      };
      report();
      return history.subscribe(report);
    }, [history]);
    function error(e: unknown) {
      events.current.onError(e instanceof Error ? e.message : String(e));
    }
    async function perform(action: () => Promise<void>) {
      if (locked.current) return false;
      locked.current = true;
      setBusy(true);
      try {
        await action();
        return true;
      } catch (e) {
        error(e);
        return false;
      } finally {
        locked.current = false;
        setBusy(false);
      }
    }
    function patchDoc(patch: Partial<StudioDocument>) {
      const d = history.draft;
      if (d) history.edit({ ...d, doc: { ...d.doc, ...patch } });
    }
    function pick(next: StudioDraft, saved: boolean) {
      history.open(next, saved);
      setSelected(next.doc.layers.at(-1)?.id ?? null);
      setNotice('');
      setTool('select');
      setTab('图层');
    }
    async function save() {
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      )
        document.activeElement.blur();
      const d = history.draft;
      if (!d || !history.dirty) return true;
      const saved = await perform(async () => {
        await request('studio-save', d);
        history.markSaved(d);
        await refresh();
        window.studio.reportStudioDirty?.(history.dirty);
        setNotice(history.dirty ? '已保存先前版本，处理稿还有新更改' : '处理稿已保存');
      });
      return saved && !history.dirty;
    }
    function switchTo(next: () => void) {
      if (locked.current) return;
      if (history.dirty) {
        pending.current = next;
        setGuard(true);
      } else next();
    }
    function newDoc() {
      switchTo(() =>
        setNewForm({
          name: '新处理稿',
          width: project.width,
          height: project.height,
          background: 'transparent',
        }),
      );
    }
    function open(id: string) {
      if (doc?.id === id) return;
      switchTo(() => void perform(async () => pick(await request('studio-open', { id }), true)));
    }
    function addImage(id: string) {
      const asset = project.assets.find((a) => a.id === id && a.kind === 'image');
      if (!asset || missing.includes(id)) {
        error('请选择可用的图片素材');
        return;
      }
      const d = history.draft;
      if (!d) {
        const n = blank(
          asset.name,
          Math.min(8192, asset.width || project.width),
          Math.min(8192, asset.height || project.height),
          'transparent',
        );
        n.doc.layers = [imageLayer(asset, n.doc.width, n.doc.height)];
        pick(n, false);
        return;
      }
      const img = imageLayer(asset, d.doc.width, d.doc.height);
      patchDoc({ layers: [...d.doc.layers, img] });
      setSelected(img.id);
      setTab('图层');
    }
    function sendImage(id: string) {
      const a = project.assets.find((x) => x.id === id && x.kind === 'image');
      if (!a || missing.includes(id)) {
        error('图片素材缺失');
        return;
      }
      if (a.sourceDocId && doc?.id === a.sourceDocId) return;
      switchTo(
        () =>
          void perform(async () => {
            if (
              a.sourceDocId &&
              (await request('studio-list')).some((x) => x.id === a.sourceDocId)
            ) {
              pick(await request('studio-open', { id: a.sourceDocId }), true);
              return;
            }
            const d = blank(
              a.name,
              Math.min(8192, a.width || project.width),
              Math.min(8192, a.height || project.height),
              'transparent',
            );
            d.doc.layers.push(imageLayer(a, d.doc.width, d.doc.height));
            d.doc.defaultTargetBinId = a.binId ?? null;
            pick(d, false);
          }),
      );
    }
    function replace(next: StudioLayer) {
      const d = history.draft;
      if (!d) return;
      const pixels = { ...d.pixels };
      if (next.type === 'image' && !next.hasMask) delete pixels['masks/' + next.id + '.png'];
      history.edit({
        ...d,
        pixels,
        doc: { ...d.doc, layers: d.doc.layers.map((l) => (l.id === next.id ? next : l)) },
      });
    }
    /**
     * One history.edit for every row touched by a list gesture. Visibility, lock
     * and name never touch mask pixels, so a drag-paint across rows still lands
     * as one undo step and Ctrl+Z restores the whole gesture.
     */
    function patchLayers(
      ids: readonly string[],
      patch: (item: StudioLayer) => Partial<StudioLayer>,
    ) {
      const d = history.draft;
      if (!d || !ids.length) return;
      const wanted = new Set(ids);
      history.edit({
        ...d,
        doc: {
          ...d.doc,
          layers: d.doc.layers.map((item) =>
            wanted.has(item.id) ? ({ ...item, ...patch(item) } as StudioLayer) : item,
          ),
        },
      });
    }
    function remove() {
      const d = history.draft;
      if (!d || !layer || layer.locked) return;
      const pixels = { ...d.pixels };
      delete pixels['paint/' + layer.id + '.png'];
      delete pixels['masks/' + layer.id + '.png'];
      const layers = d.doc.layers.filter((l) => l.id !== layer.id);
      history.edit({ ...d, pixels, doc: { ...d.doc, layers } });
      setSelected(layers.at(-1)?.id ?? null);
    }
    function move(step: number) {
      if (!doc || !layer || layer.locked) return;
      const layers = [...doc.layers],
        from = layers.indexOf(layer),
        to = from + step;
      if (to < 0 || to >= layers.length) return;
      [layers[from], layers[to]] = [layers[to], layers[from]];
      patchDoc({ layers });
    }
    function openExternal() {
      const id = layer?.type === 'image' ? layer.assetId : doc?.linkedAssetId;
      if (id) void perform(() => request('studio-open-external', { assetId: id }));
      else error('请选择图片图层');
    }
    function publish(mode: 'new' | 'update' | 'layer' | 'selection' = 'new') {
      if (!doc) return;
      setName((mode === 'layer' || mode === 'selection' ? layer?.name : doc.name) || doc.name);
      setTrim(mode === 'layer' || mode === 'selection');
      setPadding(0);
      setDig(false);
      setPublishMode(mode);
    }
    async function finishPublish() {
      const d = history.draft,
        c = canvas.current,
        mode = publishMode;
      if (!d || !c || !mode) return;
      await perform(async () => {
        const png = await c.output(
          mode === 'layer' || mode === 'selection' ? mode : 'all',
          trim,
          padding,
        );
        const result = await request('studio-publish', {
          draft: d,
          png,
          name: name.trim(),
          mode: mode === 'layer' || mode === 'selection' ? 'part' : mode,
          binId: d.doc.defaultTargetBinId,
        });
        history.published(result.draft);
        if (mode === 'selection' && dig) c.eraseSelection();
        setPublishMode(null);
        await refresh();
        setNotice(mode === 'update' ? '已更新链接成品' : '已发布到素材库');
      });
    }
    useImperativeHandle(ref, () => ({
      referencedAssets: () => history.referencedAssets(),
      newDoc,
      sendImage,
      save,
      undo: () => history.undo(),
      redo: () => history.redo(),
      publish: () => publish(),
      openExternal,
    }));
    useEffect(() => {
      if (!active) return;
      const handle = (e: KeyboardEvent) => {
        if (
          e.defaultPrevented ||
          isShortcutInput(e.target) ||
          hasWorkbenchModal(document) ||
          newForm ||
          guard ||
          deleteId ||
          publishMode ||
          busy
        )
          return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
          e.preventDefault();
          canvas.current?.clearSelection();
          return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const found = toolDefs.find((t) => t[2] && t[2] === e.key.toUpperCase());
        if (found) {
          e.preventDefault();
          setTool(found[0]);
        } else if (e.key === '[' || e.key === ']') {
          e.preventDefault();
          setOptions((o) => ({
            ...o,
            size: Math.max(1, Math.min(512, o.size + (e.key === '[' ? -4 : 4))),
          }));
        } else if (e.key === 'Delete') {
          e.preventDefault();
          if (canvas.current?.hasSelection?.()) canvas.current.eraseSelection();
          else remove();
        }
      };
      document.addEventListener('keydown', handle);
      return () => document.removeEventListener('keydown', handle);
    });
    const opt = <K extends keyof StudioToolOptions>(key: K, value: StudioToolOptions[K]) =>
      setOptions((o) => ({ ...o, [key]: value }));
    const linked = !!doc?.linkedAssetId && project.assets.some((a) => a.id === doc.linkedAssetId);
    const missingBin =
      !!doc?.defaultTargetBinId &&
      !project.assetBins.some((bin) => bin.id === doc.defaultTargetBinId);
    const studioLayers: PsLayerItem[] = [...(doc?.layers ?? [])].reverse().map((item) => {
      const imageAsset =
        item.type === 'image'
          ? project.assets.find((asset) => asset.id === item.assetId && asset.kind === 'image')
          : undefined;
      const lost = item.type === 'image' && (!imageAsset || missing.includes(item.assetId));
      const badges: PsLayerBadge[] = [];
      if (item.type === 'image' && item.hasMask)
        badges.push({
          label: '蒙版',
          tone: 'accent',
          title: '带蒙版：蒙版擦除/还原工具可继续编辑',
        });
      if (item.type === 'paint') badges.push({ label: '补色', title: '补色像素图层' });
      if (item.type === 'shape') badges.push({ label: '形状', title: '简易图形图层' });
      if (lost) badges.push({ label: '缺失', tone: 'danger', title: '源图片缺失' });
      return {
        id: item.id,
        name: item.name,
        kind: item.type,
        thumbnailUrl: imageAsset && !lost ? assetURL(project, imageAsset.id) : null,
        thumbnailCrop:
          item.type === 'image' && item.crop
            ? {
                x: item.crop.left,
                y: item.crop.top,
                width: Math.max(0.001, item.crop.right - item.crop.left),
                height: Math.max(0.001, item.crop.bottom - item.crop.top),
              }
            : null,
        visible: item.visible,
        locked: item.locked,
        badges,
        textPreview: item.type === 'text' ? item.style.text : '',
      };
    });

    return (
      <section
        className="studio-workspace"
        data-testid="studio-workspace"
        aria-label="素材处理"
        aria-busy={busy}
        hidden={!active}
      >
        <nav aria-label="处理工具" className="studio-tools">
          {toolDefs.map(([id, title, key, icon]) => (
            <button
              key={id}
              title={title + (key ? ' (' + key + ')' : '')}
              aria-label={title}
              aria-pressed={tool === id}
              onClick={() => setTool(id)}
            >
              {icon}
            </button>
          ))}
        </nav>
        <aside className="studio-left">
          <nav className="studio-tabs">
            {['处理稿', '图层', '素材'].map((t) => (
              <button aria-pressed={tab === t} key={t} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </nav>
          {tab === '素材' ? (
            renderAssets(addImage)
          ) : tab === '处理稿' ? (
            <div className="studio-list">
              <button onClick={newDoc}>＋ 新建处理稿</button>
              {draft && !list.some((item) => item.id === doc?.id) && (
                <div>{doc?.name} · 未保存</div>
              )}
              {list.map((item) => (
                <div className="studio-row" key={item.id}>
                  <button
                    aria-pressed={item.id === doc?.id}
                    onClick={() => open(item.id)}
                    title={item.updatedAt}
                  >
                    {item.name}
                  </button>
                  <button
                    aria-label={'删除处理稿 ' + item.name}
                    onClick={() => setDeleteId(item.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="studio-list">
              <PsLayersList
                key={doc?.id}
                items={studioLayers}
                selectedIds={selected ? [selected] : []}
                multiSelect={false}
                lockBlocksVisibility={false}
                onSelectionChange={(ids) => setSelected(ids[ids.length - 1] ?? null)}
                onToggleVisibility={(ids, visible) => patchLayers(ids, () => ({ visible }))}
                onToggleLock={(ids, locked) => patchLayers(ids, () => ({ locked }))}
                onRename={(id, name) => patchLayers([id], () => ({ name }))}
                onNotice={(message) => setNotice(message)}
                rowClassName="studio-row"
                ariaLabel="处理稿图层"
                emptyText="从素材库放入图片，或使用文字/图形工具添加图层。"
                footer={
                  layer ? (
                    <div className="studio-actions">
                      <button onClick={() => move(1)}>上移</button>
                      <button onClick={() => move(-1)}>下移</button>
                      <button disabled={layer.locked} onClick={remove}>
                        删除图层
                      </button>
                    </div>
                  ) : null
                }
              />
            </div>
          )}
        </aside>
        <main className="studio-center">
          <header>
            <strong>{doc?.name ?? '素材处理'}</strong>
            {doc && (
              <>
                <small>
                  {doc.width} × {doc.height}
                  {history.dirty ? ' · 未保存' : ''}
                </small>
                <button onClick={() => canvas.current?.fit()}>适配</button>
                {(['grid', 'snap', 'compare'] as const).map((k, i) => (
                  <button key={k} aria-pressed={options[k]} onClick={() => opt(k, !options[k])}>
                    {['网格', '吸附', '原图对比'][i]}
                  </button>
                ))}
                <button onClick={() => canvas.current?.trimCanvas()}>裁透明边</button>
              </>
            )}
          </header>
          {draft ? (
            <StudioCanvas
              ref={canvas}
              key={draft.doc.id}
              active={active}
              draft={draft}
              project={project}
              missing={missing}
              selectedId={layer?.id ?? null}
              onSelect={setSelected}
              onChange={(d) => history.edit(d)}
              onSelectionChange={setHasSelection}
              onDropImage={addImage}
              tool={tool}
              options={options}
              onColor={(v) => opt('color', v)}
              onError={onError}
            />
          ) : (
            <div
              className="studio-empty"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                addImage(dragAssetId(e.dataTransfer));
              }}
            >
              <h2>新建素材处理稿</h2>
              <p>从素材库拖入图片，或创建空白画布。</p>
              <button onClick={newDoc}>新建处理稿</button>
            </div>
          )}
          {notice && <output>{notice}</output>}
        </main>
        <aside className="studio-right">
          <h3>{toolDefs.find((t) => t[0] === tool)?.[1]}</h3>
          {['paint', 'eraser', 'mask-restore', 'mask-erase'].includes(tool) && (
            <>
              <StudioNumber
                label="笔刷直径"
                value={options.size}
                min={1}
                max={512}
                onChange={(v) => opt('size', v)}
              />
              <StudioNumber
                label="硬度 %"
                value={Math.round(options.hardness * 100)}
                min={0}
                max={100}
                onChange={(v) => opt('hardness', v / 100)}
              />
              <StudioNumber
                label="笔刷不透明度 %"
                value={Math.round(options.opacity * 100)}
                min={0}
                max={100}
                onChange={(v) => opt('opacity', v / 100)}
              />
            </>
          )}
          {['paint', 'shape', 'eyedropper', 'text'].includes(tool) && (
            <StudioField label="颜色">
              <input
                type="color"
                value={options.color}
                onChange={(e) => opt('color', e.target.value)}
              />
            </StudioField>
          )}
          {tool === 'shape' && (
            <StudioField label="绘制形状">
              <select
                value={options.shape}
                onChange={(e) => opt('shape', e.target.value as typeof options.shape)}
              >
                {Object.entries({
                  rect: '矩形',
                  'rounded-rect': '圆角矩形',
                  ellipse: '椭圆',
                  line: '直线',
                  arrow: '箭头',
                }).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </StudioField>
          )}
          {tool === 'wand' && (
            <>
              <StudioNumber
                label="容差"
                value={options.tolerance}
                min={0}
                max={128}
                onChange={(v) => opt('tolerance', v)}
              />
              <label>
                <input
                  type="checkbox"
                  checked={options.contiguous}
                  onChange={(e) => opt('contiguous', e.target.checked)}
                />{' '}
                仅连续区域
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={options.instantWand}
                  onChange={(e) => opt('instantWand', e.target.checked)}
                />{' '}
                点击立即去底
              </label>
            </>
          )}
          {['rect-select', 'lasso', 'wand'].includes(tool) && (
            <>
              <StudioNumber
                label="羽化半径"
                value={options.feather}
                min={0}
                max={12}
                onChange={(v) => opt('feather', v)}
              />
              <div className="studio-actions">
                <button onClick={() => canvas.current?.invertSelection()}>反选</button>
                <button onClick={() => canvas.current?.clearSelection()}>取消选区</button>
                <button onClick={() => canvas.current?.eraseSelection()}>擦除选区</button>
              </div>
            </>
          )}
          {doc && (
            <>
              <details>
                <summary>画布属性</summary>
                <StudioTextInput
                  label="处理稿名称"
                  value={doc.name}
                  onChange={(v) => patchDoc({ name: v.trim() || doc.name })}
                />
                <StudioField label="底色">
                  <input
                    type="color"
                    value={doc.background === 'transparent' ? '#ffffff' : doc.background}
                    onChange={(e) => patchDoc({ background: e.target.value })}
                  />
                </StudioField>
                <button onClick={() => patchDoc({ background: 'transparent' })}>透明背景</button>
              </details>
              {layer && (
                <>
                  <h3>图层属性</h3>
                  <StudioLayerInspector
                    key={layer.id}
                    layer={layer}
                    assets={project.assets}
                    missing={missing}
                    replace={replace}
                  />
                </>
              )}
              <h3>发布与拆件</h3>
              <StudioField label="目标素材箱">
                <select
                  value={missingBin ? '' : (doc.defaultTargetBinId ?? '')}
                  onChange={(e) => patchDoc({ defaultTargetBinId: e.target.value || null })}
                >
                  <option value="">素材库根目录</option>
                  {project.assetBins.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </StudioField>
              {missingBin && (
                <small role="status">原素材箱已删除，新素材将发布到素材库根目录。</small>
              )}
              <div className="studio-actions">
                <button disabled={busy} onClick={() => publish('new')}>
                  发布为新素材
                </button>
                <button disabled={busy || !linked} onClick={() => publish('update')}>
                  更新已链接成品
                </button>
                <button disabled={busy || !hasSelection} onClick={() => publish('selection')}>
                  抠出选区
                </button>
                <button disabled={busy || !layer} onClick={() => publish('layer')}>
                  导出当前图层
                </button>
              </div>
            </>
          )}
        </aside>
        {newForm && (
          <StudioDialog title="新建处理稿" close={() => setNewForm(null)}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                pick(
                  blank(
                    newForm.name.trim() || '新处理稿',
                    newForm.width,
                    newForm.height,
                    newForm.background,
                  ),
                  false,
                );
                setNewForm(null);
              }}
            >
              <StudioField label="名称">
                <input
                  autoFocus
                  required
                  maxLength={120}
                  value={newForm.name}
                  onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
                />
              </StudioField>
              <StudioField label="尺寸预设">
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const [width, height] = e.target.value.split('x').map(Number);
                    if (width && height) setNewForm({ ...newForm, width, height });
                  }}
                >
                  <option value="">自定义</option>
                  {[project.width + 'x' + project.height, '1024x1024', '1920x1080', '1080x1920']
                    .filter((v, i, all) => all.indexOf(v) === i)
                    .map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                </select>
              </StudioField>
              {(['width', 'height'] as const).map((k, i) => (
                <StudioField label={i ? '高' : '宽'} key={k}>
                  <input
                    type="number"
                    min={1}
                    max={8192}
                    required
                    value={newForm[k] || ''}
                    onChange={(e) => setNewForm({ ...newForm, [k]: e.target.valueAsNumber || 0 })}
                  />
                </StudioField>
              ))}
              <StudioField label="背景">
                <select
                  value={newForm.background}
                  onChange={(e) => setNewForm({ ...newForm, background: e.target.value })}
                >
                  <option value="transparent">透明</option>
                  <option value="#ffffff">白色</option>
                </select>
              </StudioField>
              <button type="submit">创建处理稿</button>
            </form>
          </StudioDialog>
        )}
        {guard && (
          <StudioDialog
            title="当前处理稿尚未保存"
            close={() => {
              setGuard(false);
              pending.current = null;
            }}
          >
            <div className="studio-actions">
              {['保存并继续', '放弃修改', '取消'].map((s, i) => (
                <button
                  key={s}
                  onClick={async () => {
                    if (i === 0 && !(await save())) return;
                    const next = pending.current;
                    pending.current = null;
                    setGuard(false);
                    if (i !== 2) next?.();
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </StudioDialog>
        )}
        {deleteId && (
          <StudioDialog title="删除处理稿" close={() => setDeleteId(null)}>
            <p>删除后无法恢复该稿及其蒙版。已发布的素材会保留。</p>
            <button
              onClick={() =>
                void perform(async () => {
                  await request('studio-delete', { id: deleteId });
                  if (doc?.id === deleteId) history.open(null, true);
                  setDeleteId(null);
                  await refresh();
                })
              }
            >
              确认删除
            </button>
          </StudioDialog>
        )}
        {publishMode && (
          <StudioDialog
            title={
              {
                new: '发布为新素材',
                update: '更新已链接成品',
                layer: '导出当前图层',
                selection: '抠出选区',
              }[publishMode]
            }
            close={() => {
              if (!busy) setPublishMode(null);
            }}
          >
            {publishMode !== 'update' && (
              <StudioField label="素材名称">
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
              </StudioField>
            )}
            <label>
              <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} />{' '}
              自动裁去透明边
            </label>
            {trim && (
              <StudioNumber
                label="透明留边 px"
                value={padding}
                min={0}
                max={64}
                onChange={setPadding}
              />
            )}
            {publishMode === 'selection' && (
              <label>
                <input type="checkbox" checked={dig} onChange={(e) => setDig(e.target.checked)} />{' '}
                发布后挖空当前层
              </label>
            )}
            <button
              disabled={busy || (publishMode !== 'update' && !name.trim())}
              onClick={() => void finishPublish()}
            >
              确认发布
            </button>
          </StudioDialog>
        )}
      </section>
    );
  },
);
function StudioDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="studio-dialog"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
    >
      <header>
        <h3>{title}</h3>
        <button aria-label="关闭" onClick={close}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
