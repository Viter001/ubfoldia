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
import { PageTextStyleFields } from './PageTextStyleFields';
import { ScrubInput } from './ScrubInput';
import { withLiveTextHeight } from '../player/LiveTextRenderer';
import {
  alignLayerPatches,
  arrangementBounds,
  distributeLayerPatches,
  fitLayerPatches,
  flipLayerPatches,
  type ArrangementAlign,
  type ArrangementAxis,
  type ArrangementFit,
  type LayerArrangementUpdate,
} from '../core/layer-arrangement';

/**
 * Single-layer static area of the unified 「图层」 panel. Positions and text
 * appearance keep reading and writing the one Layer field set; animated rows
 * follow the canvas static-first rule through setPropertyValueAt and defer to
 * 「效果控件」 for keyframes.
 */
function AnimatedBoltIcon() {
  return (
    <svg
      width="11"
      height="11"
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
  );
}

function AspectLockIcon({ locked }: { locked: boolean }) {
  return (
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
      <path d="M6.5 9.5 9.5 6.5" opacity={locked ? 1 : 0.35} />
      <path d="M7.5 11.2 5.8 12.9a2.5 2.5 0 0 1-3.5-3.5L4 7.7" />
      <path d="M8.5 4.8 10.2 3.1a2.5 2.5 0 0 1 3.5 3.5L12 8.3" />
      {!locked ? <path d="M2.5 2.5 13.5 13.5" /> : null}
    </svg>
  );
}

function ArrangeIcon({
  kind,
}: {
  kind:
    | 'left'
    | 'horizontal-center'
    | 'right'
    | 'top'
    | 'vertical-center'
    | 'bottom'
    | 'dist-h'
    | 'dist-v';
}) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === 'left' && (
        <>
          <path d="M2.5 2v12" />
          <rect x="4.5" y="4" width="8" height="3" rx="0.6" />
          <rect x="4.5" y="9" width="5" height="3" rx="0.6" />
        </>
      )}
      {kind === 'horizontal-center' && (
        <>
          <path d="M8 2v12" />
          <rect x="3.5" y="4" width="9" height="3" rx="0.6" />
          <rect x="5" y="9" width="6" height="3" rx="0.6" />
        </>
      )}
      {kind === 'right' && (
        <>
          <path d="M13.5 2v12" />
          <rect x="3.5" y="4" width="8" height="3" rx="0.6" />
          <rect x="6.5" y="9" width="5" height="3" rx="0.6" />
        </>
      )}
      {kind === 'top' && (
        <>
          <path d="M2 2.5h12" />
          <rect x="4" y="4.5" width="3" height="8" rx="0.6" />
          <rect x="9" y="4.5" width="3" height="5" rx="0.6" />
        </>
      )}
      {kind === 'vertical-center' && (
        <>
          <path d="M2 8h12" />
          <rect x="4" y="3.5" width="3" height="9" rx="0.6" />
          <rect x="9" y="5" width="3" height="6" rx="0.6" />
        </>
      )}
      {kind === 'bottom' && (
        <>
          <path d="M2 13.5h12" />
          <rect x="4" y="3.5" width="3" height="8" rx="0.6" />
          <rect x="9" y="6.5" width="3" height="5" rx="0.6" />
        </>
      )}
      {kind === 'dist-h' && (
        <>
          <path d="M2.5 2.5v11M13.5 2.5v11" />
          <rect x="6.25" y="4.5" width="3.5" height="7" rx="0.6" />
        </>
      )}
      {kind === 'dist-v' && (
        <>
          <path d="M2.5 2.5h11M2.5 13.5h11" />
          <rect x="4.5" y="6.25" width="7" height="3.5" rx="0.6" />
        </>
      )}
    </svg>
  );
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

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
  const scale = samplePropertyReadoutAt(layer, 'scale', time, 'value');
  const rotation = samplePropertyReadoutAt(layer, 'rotation', time, 'value');
  const scaleAnimated = sampled.hasScaleAnimation;
  const rotationAnimated = sampled.hasRotationAnimation;
  const motionBypassed = layer.motion?.enabled === false;
  const [aspectLocked, setAspectLocked] = useState(false);
  const patch = (value: LayerPatch) =>
    onCommand({ type: 'layer.patch', pageId: page.id, layerId: layer.id, patch: value });
  const setPosition = (x: number, y: number) =>
    patch(setPropertyValueAt(layer, 'position', { x, y }, time));
  // 点文字改框宽 = 改折行宽度，自然高度必须在同一条 layer.patch 里重算；
  // 若点文字仅修改高度且重算后与现值一致，跳过空提交避免污染脏标与撤销栈。
  const applySize = (value: LayerPatch) => {
    const resolved = withLiveTextHeight(layer, value);
    const changed =
      (resolved.width !== undefined && Math.abs(resolved.width - layer.width) >= 0.005) ||
      (resolved.height !== undefined && Math.abs(resolved.height - layer.height) >= 0.005);
    if (!changed) return;
    patch(resolved);
  };
  const setSize = (key: 'width' | 'height', raw: number) => {
    if (
      !aspectLocked ||
      !Number.isFinite(raw) ||
      raw <= 0 ||
      raw > 20000 ||
      layer.width <= 0 ||
      layer.height <= 0
    ) {
      applySize({ [key]: raw });
      return;
    }
    const minFactor = 1 / Math.min(layer.width, layer.height);
    const maxFactor = 20000 / Math.max(layer.width, layer.height);
    const factor = Math.max(minFactor, Math.min(maxFactor, raw / layer[key]));
    applySize({
      width: round2(Math.max(1, Math.min(20000, layer.width * factor))),
      height: round2(Math.max(1, Math.min(20000, layer.height * factor))),
    });
  };
  const setScale = (percent: number) => {
    if (motionBypassed) return;
    const nextX = Math.max(0.01, Math.min(100, percent / 100));
    if (layer.motion?.uniformScale === false) {
      const ratio = sampled.scaleX > 0.001 ? sampled.scaleY / sampled.scaleX : 1;
      const nextY = Math.max(0.01, Math.min(100, Math.round(nextX * ratio * 10000) / 10000));
      patch(setPropertyValueAt(layer, 'scale', { x: nextX, y: nextY }, time));
      return;
    }
    patch(setPropertyValueAt(layer, 'scale', { x: nextX }, time));
  };
  const setRotation = (degrees: number) => {
    if (motionBypassed) return;
    patch(setPropertyValueAt(layer, 'rotation', degrees, time));
  };
  const animationBadge = (
    property: AnimatableProperty,
    animated: boolean,
    testId: string,
    label: string,
  ) =>
    animated ? (
      <button
        type="button"
        className="ps-layer-animated-badge"
        data-testid={testId}
        aria-label={label}
        title={
          onOpenEffect
            ? '该属性已开启关键帧动画，当前修改作用于播放头时刻，点击前往效果控件'
            : '该属性已开启关键帧动画，请在「效果控件」中调整'
        }
        disabled={!onOpenEffect}
        onClick={() => onOpenEffect?.(property)}
      >
        <AnimatedBoltIcon />
      </button>
    ) : null;
  return (
    <div className="layer-properties ps-layer-static" data-testid="layer-properties">
      <div className="panel-title">图层属性 · {layer.name}</div>
      <Field
        label="图层名称"
        value={layer.name}
        disabled={readOnly}
        onChange={(name) => patch({ name })}
      />
      <div className="field-grid ps-layer-static-grid">
        <div className="ps-static-field">
          <span>{positionAnimated ? 'X' : 'X'}</span>
          <ScrubInput
            value={Math.round(position.value)}
            label="X"
            testId="ps-layer-x"
            decimals={0}
            min={-100000}
            max={100000}
            disabled={readOnly}
            onCommit={(x) => setPosition(x, position.secondaryValue ?? layer.y)}
          />
          {animationBadge(
            'position',
            positionAnimated,
            'ps-layer-x-animated',
            '位置已开启关键帧动画',
          )}
        </div>
        <div className="ps-static-field">
          <span>Y</span>
          <ScrubInput
            value={Math.round(position.secondaryValue ?? layer.y)}
            label="Y"
            testId="ps-layer-y"
            decimals={0}
            min={-100000}
            max={100000}
            disabled={readOnly}
            onCommit={(y) => setPosition(position.value, y)}
          />
        </div>
        <div className="ps-layer-size-row">
          <div className="ps-static-field">
            <span>宽度</span>
            <ScrubInput
              value={layer.width}
              label="宽度"
              testId="ps-layer-width"
              decimals={2}
              min={1}
              max={20000}
              disabled={readOnly}
              validateOnCommit
              onCommit={(value) => setSize('width', value)}
            />
          </div>
          <button
            type="button"
            className="ps-layer-aspect-lock"
            data-testid="ps-layer-aspect-lock"
            aria-label="等比锁定"
            aria-pressed={aspectLocked}
            title={aspectLocked ? '关闭等比锁定' : '等比锁定宽高'}
            disabled={readOnly}
            onClick={() => setAspectLocked((current) => !current)}
          >
            <AspectLockIcon locked={aspectLocked} />
          </button>
          <div className="ps-static-field">
            <span>高度</span>
            <ScrubInput
              value={layer.height}
              label="高度"
              testId="ps-layer-height"
              decimals={2}
              min={1}
              max={20000}
              disabled={readOnly}
              validateOnCommit
              onCommit={(value) => setSize('height', value)}
            />
          </div>
        </div>
        <div
          className="ps-static-field"
          title={motionBypassed ? '运动效果已关闭，请在「效果控件」中重新启用' : undefined}
        >
          <span>缩放</span>
          <ScrubInput
            value={scale.value}
            label="缩放"
            unit="%"
            testId="ps-layer-scale"
            decimals={1}
            min={1}
            max={10000}
            step={1}
            disabled={readOnly || motionBypassed}
            onCommit={setScale}
          />
          {animationBadge(
            'scale',
            scaleAnimated,
            'ps-layer-scale-animated',
            '缩放已开启关键帧动画',
          )}
        </div>
        <div
          className="ps-static-field"
          title={motionBypassed ? '运动效果已关闭，请在「效果控件」中重新启用' : undefined}
        >
          <span>旋转</span>
          <ScrubInput
            value={rotation.value}
            label="旋转"
            unit="°"
            testId="ps-layer-rotation"
            decimals={1}
            min={-3600}
            max={3600}
            step={1}
            disabled={readOnly || motionBypassed}
            onCommit={setRotation}
          />
          {animationBadge(
            'rotation',
            rotationAnimated,
            'ps-layer-rotation-animated',
            '旋转已开启关键帧动画',
          )}
        </div>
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
          <PageTextStyleFields layer={layer} readOnly={readOnly} onPatch={patch} />
          <label className="field">
            <span>文字内容</span>
            <textarea
              key={layer.text}
              defaultValue={layer.text}
              disabled={readOnly}
              onBlur={(event) => {
                const text = event.currentTarget.value;
                if (text === (layer.text ?? '')) return;
                // 点文字的自然高度与正文在同一个 layer.patch 中计算。
                patch(withLiveTextHeight({ ...layer, text }, { text }));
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
            onChange={(fontSize) => patch(withLiveTextHeight({ ...layer, fontSize }, { fontSize }))}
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
      flashNotice(
        locked
          ? trackBlocked > 0
            ? '所在对象轨已锁定'
            : '所选图层已锁定'
          : '所选图层没有可解除的图层锁',
      );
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
  const opacityBypassed = primary?.opacity?.enabled === false;
  const primaryLocked = Boolean(primary && (primary.locked || trackLocked(primary)));
  function commitOpacity(value: number) {
    if (!primary || primaryLocked || opacityBypassed) return;
    const next = Math.max(0, Math.min(100, Math.round(value)));
    const patch = setPropertyValueAt(primary, 'opacity', next / 100, timeBase);
    onCommand({ type: 'layer.patch', pageId: page.id, layerId: primary.id, patch });
  }
  const single = ids.length === 1 ? primary : undefined;
  const singleLocked = Boolean(single && (single.locked || trackLocked(single)));
  const [alignToCanvas, setAlignToCanvas] = useState(false);
  const arrangeTargets = ids
    .map((id) => layerById(id))
    .filter((item): item is Layer => writable(item));
  function arrangementTargets(): Layer[] | null {
    if (!ids.length) return null;
    if (!arrangeTargets.length) {
      flashNotice('图层已锁定，无法排版');
      return null;
    }
    const skipped = ids.length - arrangeTargets.length;
    if (skipped) flashNotice('已跳过 ' + skipped + ' 个锁定图层');
    return arrangeTargets;
  }
  function applyArrangement(updates: LayerArrangementUpdate[]) {
    // Identical geometry returns no updates: no command, no undo entry.
    if (!updates.length) return;
    onCommand({ type: 'layers.batchPatch', pageId: page.id, updates });
  }
  function arrangeAlign(align: ArrangementAlign) {
    const targets = arrangementTargets();
    if (!targets) return;
    const bounds = arrangementBounds(
      targets,
      alignToCanvas ? 'canvas' : 'selection',
      project.width,
      project.height,
      timeBase,
    );
    applyArrangement(alignLayerPatches(targets, align, bounds, timeBase));
  }
  function arrangeDistribute(axis: ArrangementAxis) {
    const targets = arrangementTargets();
    if (!targets || targets.length < 3) return;
    applyArrangement(distributeLayerPatches(targets, axis, timeBase));
  }
  function arrangeFit(fit: ArrangementFit) {
    const targets = arrangementTargets();
    if (!targets) return;
    applyArrangement(fitLayerPatches(targets, fit, project.width, project.height, timeBase));
  }
  function arrangeFlip(axis: ArrangementAxis) {
    const targets = arrangementTargets();
    if (!targets) return;
    applyArrangement(flipLayerPatches(targets, axis));
  }
  const canArrange = arrangeTargets.length > 0;
  const canDistribute = arrangeTargets.length >= 3;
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
    // Exclude track-locked rows without a layer lock so a mixed selection can
    // still unlock its layer-locked members instead of deadlocking.
    const actionable = ids.filter((id) => {
      const item = layerById(id);
      return Boolean(item && (!trackLocked(item) || item.locked));
    });
    const shouldLock =
      actionable.length > 0
        ? actionable.some((id) => {
            const item = layerById(id);
            return Boolean(item) && !item!.locked;
          })
        : true;
    setLocked(ids, shouldLock);
  }
  const toolbar = primary ? (
    <>
      <label
        className="ps-layer-opacity-field"
        title={opacityBypassed ? '不透明度已在效果控件中停用' : '不透明度'}
      >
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
          disabled={primaryLocked || opacityBypassed}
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
      <div className="ps-arrange" data-testid="ps-layer-arrange" role="group" aria-label="静态排版">
        <div className="ps-arrange-align-row">
          <button
            type="button"
            data-testid="arrange-align-left"
            title="左对齐"
            aria-label="左对齐"
            disabled={!canArrange}
            onClick={() => arrangeAlign('left')}
          >
            <ArrangeIcon kind="left" />
          </button>
          <button
            type="button"
            data-testid="arrange-align-horizontal-center"
            title="水平居中"
            aria-label="水平居中"
            disabled={!canArrange}
            onClick={() => arrangeAlign('horizontal-center')}
          >
            <ArrangeIcon kind="horizontal-center" />
          </button>
          <button
            type="button"
            data-testid="arrange-align-right"
            title="右对齐"
            aria-label="右对齐"
            disabled={!canArrange}
            onClick={() => arrangeAlign('right')}
          >
            <ArrangeIcon kind="right" />
          </button>
          <button
            type="button"
            data-testid="arrange-align-top"
            title="顶对齐"
            aria-label="顶对齐"
            disabled={!canArrange}
            onClick={() => arrangeAlign('top')}
          >
            <ArrangeIcon kind="top" />
          </button>
          <button
            type="button"
            data-testid="arrange-align-vertical-center"
            title="垂直居中"
            aria-label="垂直居中"
            disabled={!canArrange}
            onClick={() => arrangeAlign('vertical-center')}
          >
            <ArrangeIcon kind="vertical-center" />
          </button>
          <button
            type="button"
            data-testid="arrange-align-bottom"
            title="底对齐"
            aria-label="底对齐"
            disabled={!canArrange}
            onClick={() => arrangeAlign('bottom')}
          >
            <ArrangeIcon kind="bottom" />
          </button>
          <button
            type="button"
            data-testid="arrange-distribute-horizontal"
            title="水平等距分布（至少 3 个可编辑图层）"
            aria-label="水平等距分布"
            disabled={!canDistribute}
            onClick={() => arrangeDistribute('horizontal')}
          >
            <ArrangeIcon kind="dist-h" />
          </button>
          <button
            type="button"
            data-testid="arrange-distribute-vertical"
            title="垂直等距分布（至少 3 个可编辑图层）"
            aria-label="垂直等距分布"
            disabled={!canDistribute}
            onClick={() => arrangeDistribute('vertical')}
          >
            <ArrangeIcon kind="dist-v" />
          </button>
        </div>
        <div className="ps-arrange-ops-row">
          <button
            type="button"
            data-testid="arrange-align-to-canvas"
            aria-label="对齐画板"
            aria-pressed={alignToCanvas}
            title="多选时以画板而非所选联合包围盒为基准"
            disabled={arrangeTargets.length < 2}
            onClick={() => setAlignToCanvas((current) => !current)}
          >
            画板
          </button>
          <button
            type="button"
            data-testid="arrange-contain"
            title="适配画布：保持比例完整放入并居中"
            aria-label="适配画布"
            disabled={!canArrange}
            onClick={() => arrangeFit('contain')}
          >
            适配
          </button>
          <button
            type="button"
            data-testid="arrange-cover"
            title="铺满画布：保持比例覆盖整块画板并居中"
            aria-label="铺满画布"
            disabled={!canArrange}
            onClick={() => arrangeFit('cover')}
          >
            铺满
          </button>
          <button
            type="button"
            data-testid="arrange-flip-x"
            title="水平翻转：围绕各自轴点镜像"
            aria-label="水平翻转"
            aria-pressed={Boolean(primary?.flipX)}
            disabled={!canArrange}
            onClick={() => arrangeFlip('horizontal')}
          >
            水翻
          </button>
          <button
            type="button"
            data-testid="arrange-flip-y"
            title="垂直翻转：围绕各自轴点镜像"
            aria-label="垂直翻转"
            aria-pressed={Boolean(primary?.flipY)}
            disabled={!canArrange}
            onClick={() => arrangeFlip('vertical')}
          >
            垂翻
          </button>
        </div>
      </div>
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
          key={primary.id}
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
