import { useEffect, useRef, useState } from 'react';
import type { Command, Layer, LayerPatch, Page, Project } from '../core/project';
import {
  sampleLayerEffects,
  samplePropertyReadoutAt,
  setPropertyValueAt,
  type AnimatableProperty,
} from '../core/effects';
import { AssetImportProgress, type ImportProgressProps } from './AssetImportProgress';
import { assetURL } from './api';
import { imageMissing } from './media';
import { Field } from './RibbonControls';
import { PsLayersList, type PsLayerBadge, type PsLayerItem } from './PsLayersList';

/**
 * Single-layer static area of the unified 「图层」 panel. Positions and text
 * appearance keep reading and writing the one Layer field set; animated rows
 * follow the canvas static-first rule through setPropertyValueAt and defer to
 * 「效果控件」 for keyframes.
 */
function LayerProperties({
  project,
  page,
  layer,
  missing,
  time,
  readOnly,
  onCommand,
  onOpenEffect,
}: {
  project: Project;
  page: Page;
  layer: Layer;
  missing: readonly string[];
  time: number;
  readOnly: boolean;
  onCommand: (command: Command) => void;
  onOpenEffect?: (property: AnimatableProperty) => void;
}) {
  const sampled = sampleLayerEffects(layer, time);
  const position = samplePropertyReadoutAt(layer, 'position', time, 'value');
  const positionAnimated = sampled.hasPositionAnimation;
  const patch = (value: LayerPatch) =>
    onCommand({ type: 'layer.patch', pageId: page.id, layerId: layer.id, patch: value });
  const setPosition = (x: number, y: number) =>
    patch(setPropertyValueAt(layer, 'position', { x, y }, time));
  return (
    <div className="layer-properties ps-layer-static" data-testid="layer-properties">
      <div className="panel-title">图层属性 · {layer.name}</div>
      <Field
        label="图层名称"
        value={layer.name}
        disabled={readOnly}
        onChange={(name) => patch({ name })}
      />
      <div className="field-grid">
        <Field
          label={positionAnimated ? 'X ⚡' : 'X'}
          type="number"
          value={Math.round(position.value)}
          disabled={readOnly}
          onChange={(x) => setPosition(x, position.secondaryValue ?? layer.y)}
        />
        <Field
          label={positionAnimated ? 'Y ⚡' : 'Y'}
          type="number"
          value={Math.round(position.secondaryValue ?? layer.y)}
          disabled={readOnly}
          onChange={(y) => setPosition(position.value, y)}
        />
        {(['width', 'height'] as const).map((key, index) => (
          <Field
            key={key}
            label={['宽度', '高度'][index]}
            type="number"
            value={Math.round(layer[key])}
            disabled={readOnly}
            onChange={(value) => patch({ [key]: value })}
          />
        ))}
      </div>
      {positionAnimated && (
        <button
          type="button"
          className="ps-layer-animation-note"
          data-testid="ps-layer-position-animated"
          title={
            onOpenEffect
              ? '位置已开启关键帧动画，当前修改作用于播放头时刻，点击前往效果控件'
              : '位置已开启关键帧动画，请在「效果控件」中调整'
          }
          disabled={!onOpenEffect}
          onClick={() => onOpenEffect?.('position')}
        >
          ⚡ 位置动画：修改写入播放头关键帧
        </button>
      )}
      {layer.type === 'text' ? (
        <>
          <label className="field">
            <span>文字内容</span>
            <textarea
              key={layer.text}
              defaultValue={layer.text}
              disabled={readOnly}
              onBlur={(event) => {
                if (event.currentTarget.value === (layer.text ?? '')) return;
                patch({ text: event.currentTarget.value });
              }}
            />
          </label>
          <Field
            label="字号"
            type="number"
            min={1}
            max={500}
            value={layer.fontSize}
            disabled={readOnly}
            onChange={(fontSize) => patch({ fontSize })}
          />
          <Field
            label="文字颜色"
            type="color"
            value={layer.color}
            disabled={readOnly}
            onChange={(color) => patch({ color })}
          />
          <label className="field">
            <span>对齐</span>
            <select
              value={layer.align}
              disabled={readOnly}
              onChange={(event) => patch({ align: event.target.value as Layer['align'] })}
            >
              <option value="left">左对齐</option>
              <option value="center">居中</option>
              <option value="right">右对齐</option>
            </select>
          </label>
        </>
      ) : null}
      {layer.type === 'image' && imageMissing(project, layer, missing) ? (
        <p className="help">图片文件缺失：使用列表行内的「重新链接」选择现有图片。</p>
      ) : null}
    </div>
  );
}
export function LayersPanel({
  project,
  page,
  layer,
  selectedLayerId,
  selectedLayerIds,
  missing,
  onSelectLayer,
  onSelectLayers,
  onCommand,
  time,
  onAddText,
  onOpenEffect,
  ...progress
}: ImportProgressProps & {
  project: Project;
  page: Page;
  /** Primary layer, kept for backward compatibility with the single-select host. */
  layer?: Layer;
  selectedLayerId: string;
  /** Controlled multi-selection; the page host wires this for canvas sync. */
  selectedLayerIds?: readonly string[];
  missing: string[];
  onSelectLayer: (id: string) => void;
  /** Optional multi-selection callback for the canvas-linked selection (M2.1-C). */
  onSelectLayers?: (ids: string[], activeId: string) => void;
  onCommand: (command: Command) => void;
  /** Playhead in page-local seconds; static writes fall back to the clip start. */
  time?: number;
  onAddText?: () => void;
  onOpenEffect?: (property: AnimatableProperty) => void;
}) {
  const controlled = selectedLayerIds !== undefined;
  const [ownIds, setOwnIds] = useState<string[]>(() => (selectedLayerId ? [selectedLayerId] : []));
  const externalRef = useRef(selectedLayerId);
  useEffect(() => {
    if (controlled) return;
    if (selectedLayerId === externalRef.current) return;
    externalRef.current = selectedLayerId;
    setOwnIds(selectedLayerId ? [selectedLayerId] : []);
  }, [controlled, selectedLayerId]);
  const rawIds = controlled ? [...selectedLayerIds] : ownIds;
  // A deleted layer must never keep a phantom selection or a stale static area.
  const ids = rawIds.filter((id) => page.layers.some((item) => item.id === id));
  const activeId = ids.length ? ids[ids.length - 1] : '';
  const primary = ids.length
    ? (page.layers.find((item) => item.id === activeId) ??
      (layer?.id === activeId ? layer : undefined))
    : undefined;
  const timeBase = time ?? primary?.appearAt ?? 0;
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef<number | null>(null);
  const [relinkId, setRelinkId] = useState('');
  useEffect(
    () => () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    },
    [],
  );
  function flashNotice(message: string) {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 3200);
  }
  function layerById(id: string) {
    return page.layers.find((item) => item.id === id);
  }
  function trackOf(item: Layer) {
    const index = page.objectTracks.findIndex((track) => track.id === item.trackId);
    return index >= 0 ? { track: page.objectTracks[index], index } : undefined;
  }
  function trackLocked(item: Layer) {
    return Boolean(trackOf(item)?.track.locked);
  }
  function writable(item: Layer | undefined) {
    return Boolean(item) && !item!.locked && !trackLocked(item!);
  }
  function dispatch(targetIds: readonly string[], patch: LayerPatch) {
    if (!targetIds.length) return;
    if (targetIds.length === 1) {
      onCommand({ type: 'layer.patch', pageId: page.id, layerId: targetIds[0], patch });
      return;
    }
    onCommand({
      type: 'layers.batchPatch',
      pageId: page.id,
      updates: targetIds.map((layerId) => ({ layerId, patch })),
    });
  }
  function setVisibility(targetIds: readonly string[], visible: boolean) {
    const targets = targetIds.filter((id) => writable(layerById(id)));
    const skipped = targetIds.length - targets.length;
    if (!targets.length) {
      flashNotice('图层已锁定，无法更改显隐');
      return;
    }
    if (skipped) flashNotice('已跳过 ' + skipped + ' 个锁定图层');
    dispatch(targets, { visible });
  }
  function setLocked(targetIds: readonly string[], locked: boolean) {
    const targets = targetIds.filter((id) => {
      const item = layerById(id);
      if (!item) return false;
      if (!locked) return Boolean(item.locked);
      return writable(item);
    });
    // Already-locked members stay untouched and silent; only a track lock that
    // actually blocked the request is worth a hint.
    const trackBlocked = locked
      ? targetIds.filter((id) => {
          const item = layerById(id);
          return Boolean(item) && !item!.locked && trackLocked(item!);
        }).length
      : 0;
    if (!targets.length) {
      flashNotice(locked ? '所选图层已锁定' : '所选图层没有可解除的图层锁');
      return;
    }
    if (trackBlocked) flashNotice('已跳过 ' + trackBlocked + ' 个轨锁图层');
    dispatch(targets, { locked });
  }
  function changeSelection(next: readonly string[], nextActive: string) {
    if (!controlled) setOwnIds([...next]);
    externalRef.current = nextActive;
    if (onSelectLayers) onSelectLayers([...next], nextActive);
    else if (nextActive !== selectedLayerId) onSelectLayer(nextActive);
  }
  function reorderLayer(id: string, visualIndex: number) {
    const targetIndex = page.layers.length - 1 - visualIndex;
    onCommand({ type: 'layer.reorder', pageId: page.id, layerId: id, targetIndex });
  }
  const missingIds = new Set(
    page.layers.filter((item) => imageMissing(project, item, missing)).map((item) => item.id),
  );
  const imageAssets = project.assets.filter(
    (asset) => asset.kind === 'image' && !missing.includes(asset.id),
  );
  const items: PsLayerItem[] = [...page.layers].reverse().map((item) => {
    const found = trackOf(item);
    const badges: PsLayerBadge[] = [];
    if (found) {
      badges.push({
        label: '对象 ' + (page.objectTracks.length - found.index),
        title: found.track.visible ? '所在对象轨' : '所在对象轨已隐藏',
      });
      if (!found.track.visible) badges.push({ label: '轨隐', tone: 'muted' });
      if (found.track.locked) badges.push({ label: '轨锁', tone: 'danger', title: '对象轨已锁定' });
    }
    if (missingIds.has(item.id)) badges.push({ label: '缺失', tone: 'danger' });
    return {
      id: item.id,
      name: item.name,
      kind: item.type,
      thumbnailUrl:
        item.type === 'image' && item.assetId && !missingIds.has(item.id)
          ? assetURL(project, item.assetId)
          : null,
      thumbnailCrop:
        item.crop && item.crop.enabled !== false
          ? {
              x: item.crop.x,
              y: item.crop.y,
              width: item.crop.width,
              height: item.crop.height,
            }
          : null,
      visible: item.visible,
      locked: Boolean(item.locked),
      readOnly: Boolean(found?.track.locked),
      muted: found ? !found.track.visible : false,
      badges,
      textPreview: item.type === 'text' ? (item.text ?? '') : '',
    };
  });
  const opacity = primary
    ? samplePropertyReadoutAt(primary, 'opacity', timeBase, 'value').value
    : 100;
  const opacityAnimated = Boolean(
    primary && sampleLayerEffects(primary, timeBase).hasOpacityAnimation,
  );
  const primaryLocked = Boolean(primary && (primary.locked || trackLocked(primary)));
  function commitOpacity(value: number) {
    if (!primary || primaryLocked) return;
    const next = Math.max(0, Math.min(100, Math.round(value)));
    const patch = setPropertyValueAt(primary, 'opacity', next / 100, timeBase);
    onCommand({ type: 'layer.patch', pageId: page.id, layerId: primary.id, patch });
  }
  const single = ids.length === 1 ? primary : undefined;
  const singleLocked = Boolean(single && (single.locked || trackLocked(single)));
  function duplicateLayer() {
    if (!single || singleLocked) return;
    onCommand({ type: 'layer.duplicate', pageId: page.id, layerId: single.id });
  }
  /**
   * Bottom-bar front/back shares layer.reorder with the drag gesture: one
   * command moves the stacking slot (inserting an adjacent object track when
   * needed) and the front end never re-orders any other module by hand.
   */
  function moveLayer(delta: number) {
    if (!single || singleLocked) return;
    const index = page.layers.findIndex((item) => item.id === single.id);
    if (index < 0) return;
    const targetIndex = Math.min(page.layers.length - 1, Math.max(0, index + delta));
    if (targetIndex === index) return;
    onCommand({ type: 'layer.reorder', pageId: page.id, layerId: single.id, targetIndex });
  }
  function deleteLayer() {
    if (!single || singleLocked) return;
    onCommand({ type: 'layer.delete', pageId: page.id, layerId: single.id });
  }
  function toggleToolbarLock() {
    if (!ids.length) return;
    const shouldLock = ids.some((id) => {
      const item = layerById(id);
      return Boolean(item) && !item!.locked;
    });
    setLocked(ids, shouldLock);
  }
  const toolbar = primary ? (
    <>
      <label className="ps-layer-opacity-field" title="不透明度">
        <span>不透明度</span>
        <input
          type="number"
          min={0}
          max={100}
          step={1}
          data-testid="ps-layer-opacity"
          aria-label="不透明度"
          key={`${primary.id}:${Math.round(opacity)}`}
          defaultValue={Math.round(opacity)}
          disabled={primaryLocked}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          onBlur={(event) => {
            const value = Number(event.currentTarget.value);
            if (Number.isFinite(value) && Math.round(value) !== Math.round(opacity)) {
              commitOpacity(value);
            }
          }}
        />
        <span>%</span>
      </label>
      {opacityAnimated ? (
        <button
          type="button"
          className="ps-layer-animated-badge"
          data-testid="ps-layer-opacity-animated"
          aria-label="不透明度已开启关键帧动画"
          title={
            onOpenEffect
              ? '该属性已开启关键帧动画，当前修改作用于播放头时刻，点击前往效果控件'
              : '该属性已开启关键帧动画，请在「效果控件」中调整'
          }
          disabled={!onOpenEffect}
          onClick={() => onOpenEffect?.('opacity')}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9.2 1.5 3.5 9h4.2l-.9 5.5L12.5 7H8.3l.9-5.5Z" />
          </svg>
        </button>
      ) : null}
      <button
        type="button"
        className="ps-layer-toolbar-lock"
        data-testid="ps-layer-toolbar-lock"
        aria-label="锁定所选图层"
        aria-pressed={Boolean(primary.locked)}
        title={primary.locked ? '解除所选图层的图层锁' : '锁定所选图层'}
        onClick={toggleToolbarLock}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <rect x="3.5" y="7" width="9" height="7" rx="1.5" />
          <path d={primary.locked ? 'M5 7V5a3 3 0 0 1 6 0v2' : 'M5 7V5a3 3 0 0 1 5.8-1'} />
        </svg>
      </button>
    </>
  ) : null;
  const footer = (
    <div className="ps-layer-actions">
      {onAddText ? (
        <button type="button" aria-label="添加文字图层" title="添加文字图层" onClick={onAddText}>
          ＋文字
        </button>
      ) : null}
      <button
        type="button"
        data-testid="ps-layer-duplicate"
        aria-label="复制图层"
        title="原位复制：保留时间、姿态与内容，落在相邻前景轨"
        disabled={!single || singleLocked}
        onClick={duplicateLayer}
      >
        复制
      </button>
      <button
        type="button"
        aria-label="上移一层"
        title="上移一层"
        disabled={!single || singleLocked}
        onClick={() => moveLayer(1)}
      >
        ▲
      </button>
      <button
        type="button"
        aria-label="下移一层"
        title="下移一层"
        disabled={!single || singleLocked}
        onClick={() => moveLayer(-1)}
      >
        ▼
      </button>
      <button
        type="button"
        className="ps-layer-delete"
        data-testid="ps-layer-delete"
        aria-label="删除图层"
        title="删除图层（可撤销）"
        disabled={!single || singleLocked}
        onClick={deleteLayer}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5" />
        </svg>
      </button>
      <button
        type="button"
        className="ps-layer-page"
        aria-label="页面属性"
        onClick={() => changeSelection([], '')}
      >
        页面属性
      </button>
    </div>
  );
  return (
    <aside className="library">
      <AssetImportProgress {...progress} />
      <p className="help padded ps-layers-hint">上方在前，隐藏后可从列表恢复。</p>
      <PsLayersList
        key={page.id}
        items={items}
        selectedIds={ids}
        onSelectionChange={changeSelection}
        onToggleVisibility={setVisibility}
        onToggleLock={setLocked}
        onRename={(id, name) =>
          onCommand({ type: 'layer.patch', pageId: page.id, layerId: id, patch: { name } })
        }
        onReorder={reorderLayer}
        onNotice={flashNotice}
        rowClassName="layer-row"
        className="ps-layers-page"
        ariaLabel="图层列表"
        searchPlaceholder="搜索图层"
        toolbar={toolbar}
        footer={footer}
        emptyText="添加文字或从素材库选择图片，开始制作这一页。"
        renderTrailing={(item) =>
          missingIds.has(item.id) ? (
            <>
              <button
                type="button"
                className="ps-layer-relink"
                data-testid="ps-layer-relink"
                aria-label={'重新链接 ' + item.name}
                disabled={item.locked || item.readOnly}
                onClick={(event) => {
                  event.stopPropagation();
                  setRelinkId((current) => (current === item.id ? '' : item.id));
                }}
              >
                重新链接
              </button>
              {relinkId === item.id && !item.locked && !item.readOnly ? (
                <div className="ps-layer-relink-menu" aria-label="选择现有图片">
                  {imageAssets.length ? (
                    imageAssets.map((asset) => (
                      <button
                        type="button"
                        key={asset.id}
                        onClick={(event) => {
                          event.stopPropagation();
                          setRelinkId('');
                          onCommand({
                            type: 'layer.patch',
                            pageId: page.id,
                            layerId: item.id,
                            patch: { assetId: asset.id },
                          });
                        }}
                      >
                        {asset.name}
                      </button>
                    ))
                  ) : (
                    <span className="ps-layer-relink-empty">没有可用的图片素材</span>
                  )}
                </div>
              ) : null}
            </>
          ) : null
        }
      />
      {notice ? (
        <output
          className="ps-layers-notice"
          role="status"
          aria-live="polite"
          data-testid="ps-layers-notice"
        >
          {notice}
        </output>
      ) : null}
      {ids.length > 1 ? (
        <div className="ps-layer-multi" data-testid="ps-layer-multi">
          <div className="panel-title">已选 {ids.length} 个图层</div>
          <p className="help">
            主项：{primary?.name ?? '—'}
            。多选时不在此处编辑位置与文字外观，避免误改最后一个字段；批量显隐与锁定已对齐主项状态。
          </p>
        </div>
      ) : primary ? (
        <LayerProperties
          project={project}
          page={page}
          layer={primary}
          missing={missing}
          time={timeBase}
          readOnly={primaryLocked}
          onCommand={onCommand}
          onOpenEffect={onOpenEffect}
        />
      ) : null}
    </aside>
  );
}
