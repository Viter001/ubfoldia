import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Layer, LayerPatch } from '../core/project';
import {
  PAGE_FONT_FAMILIES,
  PAGE_TEXT_DEFAULT_LINE_HEIGHT,
  PAGE_TEXT_PRESETS,
  applyPageTextPreset,
  safeFontFamilyStack,
  type PageTextGradient,
  type PageTextPreset,
  type PageTextStyle,
} from '../core/text-style';
import { gradientCss, withLiveTextHeight, type TextMeasure } from '../player/LiveTextRenderer';
import { Field } from './RibbonControls';
import { ScrubInput } from './ScrubInput';

/**
 * 「图层」面板文字区的艺术字与排版增量（M3.1-B）。
 *
 * 所有写入都走同一个 `layer.patch`：预设一次写 color + textStyle，
 * 调参按字段合并后整体替换 textStyle；点文字的高度在同一条 patch 里
 * 由共享排版测量回写，区域文字与旧图层不改尺寸。手动改动后仍标记最近套用的预设。
 */

function compactStyle(style: PageTextStyle): PageTextStyle {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(style)) if (value !== undefined) out[key] = value;
  return out as PageTextStyle;
}

/**
 * 合并现有 textStyle，保留最近套用的预设，在点文字上附带自然高度。
 */
export function textStylePatch(
  layer: Layer,
  changes: Partial<PageTextStyle>,
  options: { measure?: TextMeasure | null } = {},
): LayerPatch {
  const next = compactStyle({
    ...(layer.textStyle ?? {}),
    ...changes,
  });
  const patch: LayerPatch = { textStyle: next };
  return withLiveTextHeight(layer, patch, options.measure ?? null);
}

/**
 * 套用艺术字预设：一次 patch 同时写 color 与 textStyle，保留正文、字号、
 * 对齐与横竖/框语义（`applyPageTextPreset` 会带回 writingMode/frameMode）。
 */
export function presetTextPatch(
  layer: Layer,
  presetId: string,
  measure?: TextMeasure | null,
): LayerPatch | null {
  const applied = applyPageTextPreset(presetId, layer.textStyle);
  if (!applied) return null;
  const patch: LayerPatch = { color: applied.color, textStyle: applied.textStyle };
  return withLiveTextHeight(layer, patch, measure ?? null);
}

/** 预设卡面外框样式（底框背景与边框，避免与文字 background-clip: text 冲突）。 */
function presetPreviewBoxStyle(preset: PageTextPreset): CSSProperties {
  const box = preset.textStyle.box;
  const surface: CSSProperties = {};
  if (box?.fill) surface.backgroundColor = box.fill;
  if (box?.stroke && (box.strokeWidth ?? 0) > 0) {
    surface.border = Math.min(2, box.strokeWidth ?? 0) + 'px solid ' + box.stroke;
  }
  return surface;
}

/** 预设卡面预览：直接由同一份样式数据推导，不改动任何工程字段。 */
export function presetPreviewStyle(preset: PageTextPreset): CSSProperties {
  const style = preset.textStyle;
  const preview: CSSProperties = { color: preset.color };
  if (style.gradient) {
    preview.color = 'transparent';
    preview.backgroundImage = gradientCss(style.gradient);
    preview.backgroundClip = 'text';
    preview.WebkitBackgroundClip = 'text';
  }
  if (style.fontFamily) preview.fontFamily = safeFontFamilyStack(style.fontFamily);
  if (style.fontWeight) preview.fontWeight = style.fontWeight;
  if (style.fontStyle) preview.fontStyle = style.fontStyle;
  if (style.strokeColor && (style.strokeWidth ?? 0) > 0) {
    preview.WebkitTextStroke = Math.min(1.5, style.strokeWidth ?? 0) + 'px ' + style.strokeColor;
  }
  if (style.shadow) {
    const dx = Math.max(-4, Math.min(4, style.shadow.offsetX));
    const dy = Math.max(-4, Math.min(4, style.shadow.offsetY));
    const blur = Math.max(0, Math.min(8, style.shadow.blur));
    if (style.gradient) {
      // Chromium paints text-shadow on top of background-clip:text transparent fills;
      // drop-shadow preserves the gold/neon gradient cleanly behind the glyph.
      preview.filter = `drop-shadow(${dx}px ${dy}px ${blur}px ${style.shadow.color})`;
    } else {
      preview.textShadow = `${dx}px ${dy}px ${blur}px ${style.shadow.color}`;
    }
  }
  return preview;
}

/**
 * 原生取色器：与 `Field type="color"` 一致，只在关闭取色器（blur）时提交一次，
 * 避免拖动取色期间产生多步撤销。
 */
function ColorInput({
  label,
  value,
  testId,
  disabled = false,
  onCommit,
}: {
  label: string;
  value: string;
  testId?: string;
  disabled?: boolean;
  onCommit: (value: string) => void;
}) {
  return (
    <input
      type="color"
      aria-label={label}
      title={label}
      data-testid={testId}
      key={value}
      defaultValue={value}
      disabled={disabled}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
      onBlur={(event) => {
        const next = event.currentTarget.value;
        if (next.toLowerCase() !== value.toLowerCase()) onCommit(next);
      }}
    />
  );
}

function normalizeGradient(gradient: PageTextGradient): PageTextGradient {
  const stops = [...gradient.stops]
    .slice(0, 16)
    .sort((a, b) => a.offset - b.offset)
    .map((stop) => ({ offset: Math.max(0, Math.min(1, stop.offset)), color: stop.color }));
  return { angle: gradient.angle, stops };
}

export type PageTextStyleFieldsProps = {
  layer: Layer;
  readOnly?: boolean;
  onPatch: (patch: LayerPatch) => void;
  /** 测试/宿主注入的排版测量（与 SVG 同一字体和布局）。 */
  measure?: TextMeasure | null;
};

export function PageTextStyleFields({
  layer,
  readOnly = false,
  onPatch,
  measure,
}: PageTextStyleFieldsProps) {
  const style = layer.textStyle ?? {};
  const isCustomFontStack =
    Boolean(style.fontFamily) &&
    !PAGE_FONT_FAMILIES.some((item) => item.stack === style.fontFamily);
  const [customFamily, setCustomFamily] = useState(isCustomFontStack);
  useEffect(() => {
    setCustomFamily(isCustomFontStack);
  }, [layer.id, isCustomFontStack, style.fontFamily]);
  const write = (changes: Partial<PageTextStyle>) =>
    onPatch(textStylePatch(layer, changes, { measure: measure ?? null }));
  const gradient = style.gradient ?? null;
  const shadow = style.shadow ?? null;
  const box = style.box ?? null;
  const strokeActive = Boolean(style.strokeColor && (style.strokeWidth ?? 0) > 0);
  const familyValue = customFamily
    ? 'custom'
    : (PAGE_FONT_FAMILIES.find((item) => item.stack === style.fontFamily)?.id ??
      (style.fontFamily ? 'custom' : 'default'));
  const updateGradient = (next: PageTextGradient) => write({ gradient: normalizeGradient(next) });
  const updateStop = (index: number, changes: { offset?: number; color?: string }) => {
    if (!gradient) return;
    updateGradient({
      ...gradient,
      stops: gradient.stops.map((stop, at) => (at === index ? { ...stop, ...changes } : stop)),
    });
  };

  return (
    <div className="ps-text-style" data-testid="ps-text-style">
      <div
        className="ps-text-presets"
        data-testid="ps-text-presets"
        role="group"
        aria-label="艺术字快捷预设"
      >
        {PAGE_TEXT_PRESETS.map((preset) => {
          const active = layer.textStyle?.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={'ps-text-preset' + (active ? ' active' : '')}
              data-testid={'ps-text-preset-' + preset.id}
              aria-pressed={active}
              title={preset.name}
              disabled={readOnly}
              onClick={() => {
                const patch = presetTextPatch(layer, preset.id, measure ?? null);
                if (!patch) return;
                if (
                  patch.color?.toLowerCase() === layer.color?.toLowerCase() &&
                  patch.height === undefined &&
                  patch.width === undefined &&
                  JSON.stringify(patch.textStyle) === JSON.stringify(layer.textStyle)
                ) {
                  return;
                }
                onPatch(patch);
              }}
            >
              <span
                className="ps-text-preset-preview"
                aria-hidden="true"
                style={presetPreviewBoxStyle(preset)}
              >
                <span className="ps-text-preset-glyph" style={presetPreviewStyle(preset)}>
                  字
                </span>
              </span>
              <span className="ps-text-preset-label">{preset.name}</span>
            </button>
          );
        })}
      </div>

      <div className="ps-text-group" data-testid="ps-text-font">
        <div className="ps-text-group-head">
          <span>字体</span>
        </div>
        <label className="field">
          <span>字体族</span>
          <select
            data-testid="ps-text-font-family"
            value={familyValue}
            disabled={readOnly}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'custom') {
                setCustomFamily(true);
                return;
              }
              setCustomFamily(false);
              if (value === 'default') {
                if (!style.fontFamily) return;
                write({ fontFamily: undefined });
                return;
              }
              const family = PAGE_FONT_FAMILIES.find((item) => item.id === value);
              if (!family || family.stack === style.fontFamily) return;
              write({ fontFamily: family.stack });
            }}
          >
            <option value="default">跟随默认</option>
            {PAGE_FONT_FAMILIES.map((family) => (
              <option key={family.id} value={family.id}>
                {family.name}
              </option>
            ))}
            <option value="custom">自定义回退链</option>
          </select>
        </label>
        {customFamily ? (
          <Field
            label="回退链"
            value={style.fontFamily ?? ''}
            disabled={readOnly}
            onChange={(value: string) => {
              const trimmed = value.trim();
              const nextFamily = trimmed ? safeFontFamilyStack(trimmed) : undefined;
              if (nextFamily === style.fontFamily) return;
              write({ fontFamily: nextFamily });
            }}
          />
        ) : null}
        <div className="ps-text-inline">
          <label className="ps-text-toggle">
            <span>字重</span>
            <select
              data-testid="ps-text-font-weight"
              value={style.fontWeight ?? 'normal'}
              disabled={readOnly}
              onChange={(event) => {
                const fontWeight = event.target.value === 'bold' ? 'bold' : 'normal';
                if (fontWeight === (style.fontWeight ?? 'normal')) return;
                write({ fontWeight });
              }}
            >
              <option value="normal">常规</option>
              <option value="bold">加粗</option>
            </select>
          </label>
          <label className="ps-text-toggle">
            <input
              type="checkbox"
              data-testid="ps-text-italic"
              checked={style.fontStyle === 'italic'}
              disabled={readOnly}
              onChange={(event) => write({ fontStyle: event.target.checked ? 'italic' : 'normal' })}
            />
            <span>斜体</span>
          </label>
        </div>
        <div className="ps-text-inline">
          <label className="ps-text-toggle">
            <span>行高</span>
            <ScrubInput
              value={style.lineHeight ?? PAGE_TEXT_DEFAULT_LINE_HEIGHT}
              label="行高"
              testId="ps-text-line-height"
              decimals={2}
              min={0.5}
              max={5}
              step={0.05}
              disabled={readOnly}
              onCommit={(lineHeight) => write({ lineHeight })}
            />
          </label>
          <label className="ps-text-toggle">
            <span>字距</span>
            <ScrubInput
              value={style.letterSpacing ?? 0}
              label="字距"
              unit="px"
              testId="ps-text-letter-spacing"
              decimals={1}
              min={-10}
              max={100}
              step={0.5}
              disabled={readOnly}
              onCommit={(letterSpacing) => write({ letterSpacing })}
            />
          </label>
          <label className="ps-text-toggle">
            <span>方向</span>
            <select
              data-testid="ps-text-writing-mode"
              value={style.writingMode ?? 'horizontal'}
              disabled={readOnly}
              onChange={(event) => {
                const writingMode = event.target.value === 'vertical' ? 'vertical' : 'horizontal';
                if (writingMode === (style.writingMode ?? 'horizontal')) return;
                write({ writingMode });
              }}
            >
              <option value="horizontal">横排</option>
              <option value="vertical">竖排</option>
            </select>
          </label>
        </div>
      </div>

      <div className="ps-text-group" data-testid="ps-text-gradient">
        <div className="ps-text-group-head">
          <span>渐变填充</span>
          <button
            type="button"
            data-testid={gradient ? 'ps-text-gradient-remove' : 'ps-text-gradient-add'}
            disabled={readOnly}
            onClick={() =>
              gradient
                ? write({ gradient: null })
                : write({
                    gradient: {
                      angle: 90,
                      stops: [
                        { offset: 0, color: '#ffffff' },
                        { offset: 1, color: '#000000' },
                      ],
                    },
                  })
            }
          >
            {gradient ? '移除' : '启用'}
          </button>
        </div>
        {gradient ? (
          <>
            <label className="field">
              <span>渐变角度</span>
              <ScrubInput
                value={gradient.angle}
                label="渐变角度"
                unit="°"
                testId="ps-text-gradient-angle"
                decimals={0}
                min={-360}
                max={360}
                step={5}
                disabled={readOnly}
                onCommit={(angle) => updateGradient({ ...gradient, angle })}
              />
            </label>
            <div className="ps-text-stops">
              {gradient.stops.map((stop, index) => (
                <div
                  className="ps-text-stop"
                  key={index}
                  data-testid={'ps-text-gradient-stop-' + index}
                >
                  <ColorInput
                    label={'渐变颜色 ' + (index + 1)}
                    testId={'ps-text-gradient-color-' + index}
                    value={stop.color}
                    disabled={readOnly}
                    onCommit={(color) => updateStop(index, { color })}
                  />
                  <ScrubInput
                    value={stop.offset}
                    label={'渐变位置 ' + (index + 1)}
                    decimals={2}
                    min={0}
                    max={1}
                    step={0.02}
                    disabled={readOnly}
                    onCommit={(offset) => updateStop(index, { offset })}
                  />
                  <button
                    type="button"
                    aria-label={'删除渐变停靠 ' + (index + 1)}
                    disabled={readOnly || gradient.stops.length <= 2}
                    onClick={() =>
                      updateGradient({
                        ...gradient,
                        stops: gradient.stops.filter((_, at) => at !== index),
                      })
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              data-testid="ps-text-gradient-add-stop"
              disabled={readOnly || gradient.stops.length >= 16}
              onClick={() => {
                const last = gradient.stops[gradient.stops.length - 1];
                updateGradient({
                  ...gradient,
                  stops: [...gradient.stops, { offset: 1, color: last?.color ?? '#ffffff' }],
                });
              }}
            >
              添加停靠
            </button>
          </>
        ) : null}
      </div>

      <div className="ps-text-group" data-testid="ps-text-stroke">
        <div className="ps-text-group-head">
          <span>外描边</span>
          <button
            type="button"
            data-testid={strokeActive ? 'ps-text-stroke-remove' : 'ps-text-stroke-add'}
            disabled={readOnly}
            onClick={() =>
              strokeActive
                ? write({ strokeColor: null, strokeWidth: 0 })
                : write({ strokeColor: '#1a1a1a', strokeWidth: 2 })
            }
          >
            {strokeActive ? '移除' : '启用'}
          </button>
        </div>
        {strokeActive ? (
          <>
            <Field
              label="描边颜色"
              type="color"
              value={style.strokeColor ?? '#1a1a1a'}
              disabled={readOnly}
              onChange={(strokeColor: string) => write({ strokeColor })}
            />
            <label className="field">
              <span>描边宽度</span>
              <ScrubInput
                value={style.strokeWidth ?? 0}
                label="描边宽度"
                unit="px"
                testId="ps-text-stroke-width"
                decimals={1}
                min={0}
                max={24}
                step={0.5}
                disabled={readOnly}
                onCommit={(strokeWidth) =>
                  strokeWidth <= 0
                    ? write({ strokeColor: null, strokeWidth: 0 })
                    : write({ strokeWidth })
                }
              />
            </label>
          </>
        ) : null}
      </div>

      <div className="ps-text-group" data-testid="ps-text-shadow">
        <div className="ps-text-group-head">
          <span>投影 / 外发光</span>
          <button
            type="button"
            data-testid={shadow ? 'ps-text-shadow-remove' : 'ps-text-shadow-add'}
            disabled={readOnly}
            onClick={() =>
              shadow
                ? write({ shadow: null })
                : write({ shadow: { color: '#000000', blur: 8, offsetX: 0, offsetY: 4 } })
            }
          >
            {shadow ? '移除' : '启用'}
          </button>
        </div>
        {shadow ? (
          <>
            <Field
              label="阴影颜色"
              type="color"
              value={shadow.color}
              disabled={readOnly}
              onChange={(color: string) => write({ shadow: { ...shadow, color } })}
            />
            <div className="ps-text-inline">
              <label className="ps-text-toggle">
                <span>模糊</span>
                <ScrubInput
                  value={shadow.blur}
                  label="阴影模糊"
                  unit="px"
                  testId="ps-text-shadow-blur"
                  decimals={1}
                  min={0}
                  max={128}
                  step={1}
                  disabled={readOnly}
                  onCommit={(blur) => write({ shadow: { ...shadow, blur } })}
                />
              </label>
              <label className="ps-text-toggle">
                <span>X</span>
                <ScrubInput
                  value={shadow.offsetX}
                  label="阴影水平偏移"
                  testId="ps-text-shadow-x"
                  decimals={1}
                  min={-128}
                  max={128}
                  step={1}
                  disabled={readOnly}
                  onCommit={(offsetX) => write({ shadow: { ...shadow, offsetX } })}
                />
              </label>
              <label className="ps-text-toggle">
                <span>Y</span>
                <ScrubInput
                  value={shadow.offsetY}
                  label="阴影垂直偏移"
                  testId="ps-text-shadow-y"
                  decimals={1}
                  min={-128}
                  max={128}
                  step={1}
                  disabled={readOnly}
                  onCommit={(offsetY) => write({ shadow: { ...shadow, offsetY } })}
                />
              </label>
            </div>
          </>
        ) : null}
      </div>

      <div className="ps-text-group" data-testid="ps-text-box">
        <div className="ps-text-group-head">
          <span>底框</span>
          <button
            type="button"
            data-testid={box ? 'ps-text-box-remove' : 'ps-text-box-add'}
            disabled={readOnly}
            onClick={() =>
              box
                ? write({ box: null })
                : write({
                    box: {
                      fill: '#f6efe1',
                      stroke: null,
                      strokeWidth: 0,
                      radius: 8,
                      paddingX: 12,
                      paddingY: 6,
                    },
                  })
            }
          >
            {box ? '移除' : '启用'}
          </button>
        </div>
        {box ? (
          <>
            <div className="ps-text-inline">
              <label className="ps-text-toggle">
                <input
                  type="checkbox"
                  data-testid="ps-text-box-fill-toggle"
                  checked={box.fill !== null}
                  disabled={readOnly}
                  onChange={(event) =>
                    write({ box: { ...box, fill: event.target.checked ? '#f6efe1' : null } })
                  }
                />
                <span>填充</span>
              </label>
              <ColorInput
                label="底框填充色"
                testId="ps-text-box-fill"
                value={box.fill ?? '#f6efe1'}
                disabled={readOnly || box.fill === null}
                onCommit={(fill) => write({ box: { ...box, fill } })}
              />
            </div>
            <div className="ps-text-inline">
              <label className="ps-text-toggle">
                <input
                  type="checkbox"
                  data-testid="ps-text-box-stroke-toggle"
                  checked={box.stroke !== null}
                  disabled={readOnly}
                  onChange={(event) =>
                    write({
                      box: {
                        ...box,
                        stroke: event.target.checked ? '#6a472a' : null,
                        strokeWidth: event.target.checked ? Math.max(1, box.strokeWidth) : 0,
                      },
                    })
                  }
                />
                <span>描边</span>
              </label>
              <ColorInput
                label="底框描边色"
                testId="ps-text-box-stroke"
                value={box.stroke ?? '#6a472a'}
                disabled={readOnly || box.stroke === null}
                onCommit={(stroke) => write({ box: { ...box, stroke } })}
              />
            </div>
            <div className="ps-text-inline">
              <label className="ps-text-toggle">
                <span>描边宽</span>
                <ScrubInput
                  value={box.strokeWidth}
                  label="底框描边宽度"
                  unit="px"
                  testId="ps-text-box-stroke-width"
                  decimals={1}
                  min={0}
                  max={24}
                  step={0.5}
                  disabled={readOnly}
                  onCommit={(strokeWidth) => write({ box: { ...box, strokeWidth } })}
                />
              </label>
              <label className="ps-text-toggle">
                <span>圆角</span>
                <ScrubInput
                  value={box.radius}
                  label="底框圆角"
                  unit="px"
                  testId="ps-text-box-radius"
                  decimals={1}
                  min={0}
                  max={256}
                  step={1}
                  disabled={readOnly}
                  onCommit={(radius) => write({ box: { ...box, radius } })}
                />
              </label>
            </div>
            <div className="ps-text-inline">
              <label className="ps-text-toggle">
                <span>左右内边距</span>
                <ScrubInput
                  value={box.paddingX}
                  label="底框左右内边距"
                  unit="px"
                  testId="ps-text-box-padding-x"
                  decimals={1}
                  min={0}
                  max={256}
                  step={1}
                  disabled={readOnly}
                  onCommit={(paddingX) => write({ box: { ...box, paddingX } })}
                />
              </label>
              <label className="ps-text-toggle">
                <span>上下内边距</span>
                <ScrubInput
                  value={box.paddingY}
                  label="底框上下内边距"
                  unit="px"
                  testId="ps-text-box-padding-y"
                  decimals={1}
                  min={0}
                  max={256}
                  step={1}
                  disabled={readOnly}
                  onCommit={(paddingY) => write({ box: { ...box, paddingY } })}
                />
              </label>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
