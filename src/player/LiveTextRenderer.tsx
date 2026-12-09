import { useId, useMemo } from 'react';
import type { ReactNode, SVGProps } from 'react';
import type { Layer, LayerPatch } from '../core/project';
import type { LayerAnimationTextProgress } from '../core/layer-animation';
import {
  layoutPageText,
  resolvePageTextStyle,
  resolvedTextFont,
  segmentTextGraphemes,
  type PageTextColumn,
  type PageTextGradient,
  type PageTextLayout,
  type PageTextLine,
  type PageTextShadow,
  type PageTextBox,
  type ResolvedPageTextStyle,
} from '../core/text-style';

/**
 * 三端共享的页面活文字渲染（M3.1-B）。
 *
 * 编辑器画布、预览弹窗与离线作品都经由本模块的同一个 `<svg>` 数据路径：
 * 原生 `paint-order: stroke fill` + `stroke-linejoin: round` 得到圆角外描边，
 * `<linearGradient>` / `<filter>` 处理渐变与投影，竖排使用
 * `writing-mode: vertical-rl` 并从右到左分列。图层外层仍由 `Scene` 负责
 * 位置、镜像/旋转/缩放、透明度与旧淡入，所以三端不会分叉。
 */

/** 注入式文字推进量测量（沿书写方向的自然宽度，不含 letter-spacing）。 */
export type TextMeasure = (value: string) => number;

export type LiveTextMode = 'point' | 'area' | 'legacy';

export type VisibleColumn = { column: PageTextColumn; text: string };

export type LiveTextMeasurement = {
  layout: PageTextLayout;
  style: ResolvedPageTextStyle;
  mode: LiveTextMode;
  /** 渲染画布宽（图层框宽，最少 1px）。 */
  width: number;
  /** 渲染画布高：点文字随内容自然增高，区域/旧图层保持作者框高。 */
  height: number;
  /** 作者框高（本模块从不回写框架尺寸）。 */
  frameHeight: number;
  /** true 表示使用了真实浏览器 Canvas 测量，false 表示 SSR/无 DOM 的估算。 */
  measured: boolean;
  /** 首行基线相对行顶的偏移（含半行距）。 */
  baseline: number;
  visibleLines: PageTextLine[];
  visibleColumns: VisibleColumn[];
};

/** 普通层命中上限（与 layer.width/height 的 20000 一致）。 */
const MAX_FRAME_EXTENT = 20000;

let measuringCanvas: HTMLCanvasElement | null = null;

function measureContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  try {
    if (!measuringCanvas) measuringCanvas = document.createElement('canvas');
    return measuringCanvas.getContext('2d');
  } catch {
    return null;
  }
}

/** 竖排时中日韩/全角/Emoji 以整字宽（em）推进；拉丁串按旋转后的横向宽度推进。 */
function advancesByEm(token: string): boolean {
  const code = token.codePointAt(0) ?? 0;
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

const advanceCaches = new Map<string, Map<string, number>>();
const MAX_FONT_CACHES = 64;
const MAX_GLYPH_ENTRIES = 2048;

/**
 * 真实浏览器测量：返回沿书写方向的自然推进量。排版内核只按字素调用，
 * 因此宽度缓存以“字体 + 方向 + 字号 + 字素”为键，长文本保持 O(n)。
 */
function browserMeasure(font: string, vertical: boolean, fontSize: number): TextMeasure | null {
  const context = measureContext();
  if (!context) return null;
  const key = (vertical ? 'v|' : 'h|') + fontSize + '|' + font;
  let widths = advanceCaches.get(key);
  if (!widths) {
    if (advanceCaches.size >= MAX_FONT_CACHES) {
      const oldest = advanceCaches.keys().next().value;
      if (oldest !== undefined) advanceCaches.delete(oldest);
    }
    widths = new Map<string, number>();
    advanceCaches.set(key, widths);
  }
  return (value: string) => {
    if (!value) return 0;
    const cached = widths.get(value);
    if (cached !== undefined) return cached;
    let advance: number;
    if (vertical && advancesByEm(value)) advance = fontSize;
    else {
      context.font = font;
      advance = context.measureText(value).width;
    }
    if (!Number.isFinite(advance) || advance < 0) advance = 0;
    if (widths.size >= MAX_GLYPH_ENTRIES) widths.clear();
    widths.set(value, advance);
    return advance;
  };
}

const baselineOffsets = new Map<string, number>();
const MAX_BASELINE_ENTRIES = 128;

/** 字体上沿（CSS 行盒的半行距以 font ascent/descent 计）。 */
function fontBaselineOffset(font: string, fontSize: number): number {
  const cached = baselineOffsets.get(font);
  if (cached !== undefined) return cached;
  let offset = fontSize * 0.3;
  const context = measureContext();
  if (context) {
    try {
      context.font = font;
      const metrics = context.measureText('Hg');
      const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = metrics;
      if (Number.isFinite(ascent) && ascent > 0 && Number.isFinite(descent) && descent >= 0)
        offset = (ascent - descent) / 2;
    } catch {
      // Use the same proportional fallback as server-side rendering.
    }
  }
  if (baselineOffsets.size >= MAX_BASELINE_ENTRIES) baselineOffsets.clear();
  baselineOffsets.set(font, offset);
  return offset;
}

function clampFrame(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_FRAME_EXTENT, Math.max(1, value));
}

/** 竖排只取前 2 万像素内的字素，避免超长单列文本建造整列字形。 */
function columnTextWithin(column: PageTextColumn, limit: number): string {
  let used = 0;
  let text = '';
  for (const line of column.lines) {
    if (used >= limit) break;
    text += line.text;
    used += line.width;
  }
  return text;
}

/**
 * 浏览器排版测量（供 C 的画布行内编辑器复用）：与 SVG 使用同一字体、
 * 同一 `layoutPageText` 与同一测量，所以提交前的草稿高度与最终渲染一致。
 */
export function measureLiveText(
  layer: Layer,
  draftText?: string | null,
  measureOverride?: TextMeasure | null,
): LiveTextMeasurement {
  const text = draftText ?? layer.text ?? '';
  const style = resolvePageTextStyle(layer.textStyle, {
    text,
    fontSize: layer.fontSize,
    color: layer.color,
    align: layer.align,
  });
  const mode: LiveTextMode =
    style.frameMode === 'point' ? 'point' : style.frameMode === 'area' ? 'area' : 'legacy';
  const frameWidth = clampFrame(layer.width, 1);
  const frameHeight = clampFrame(layer.height, 1);
  const vertical = style.writingMode === 'vertical';
  const font = resolvedTextFont(style);
  const measure = measureOverride ?? browserMeasure(font, vertical, style.fontSize) ?? undefined;
  const layout = layoutPageText({
    text,
    fontSize: layer.fontSize,
    style: layer.textStyle,
    width: frameWidth,
    // 点文字的初始高度只是创建占位：横排不限高，竖排单列不限列长。
    height: mode === 'point' ? undefined : frameHeight,
    align: layer.align,
    measure,
  });
  const width =
    mode === 'point' && vertical
      ? Math.min(MAX_FRAME_EXTENT, Math.max(frameWidth, layout.contentWidth))
      : frameWidth;
  const height =
    mode === 'point' ? Math.min(MAX_FRAME_EXTENT, Math.max(1, layout.minHeight)) : frameHeight;
  const lineHeight = layout.lineHeight;
  const textFloor = Math.max(layout.padding.y, height - layout.padding.y);
  const visibleLines = vertical ? layout.lines : layout.lines.filter((line) => line.y < textFloor);
  const visibleColumns = vertical
    ? layout.columns
        .map((column) => ({ column, text: columnTextWithin(column, textFloor - column.y) }))
        .filter((entry) => entry.text.length > 0)
    : [];
  return {
    layout,
    style,
    mode,
    width,
    height,
    frameHeight,
    measured: Boolean(measure),
    baseline: lineHeight / 2 + fontBaselineOffset(font, style.fontSize),
    visibleLines,
    visibleColumns,
  };
}

/**
 * 点文字在同一个 `layer.patch` 里回写自然高度；区域文字与旧图层永不改尺寸。
 */
export function withLiveTextHeight(
  layer: Layer,
  patch: LayerPatch,
  measureOverride?: TextMeasure | null,
): LayerPatch {
  if (layer.type !== 'text') return patch;
  const merged = { ...layer, ...patch } as Layer;
  if (merged.textStyle?.frameMode !== 'point') return patch;
  const measured = measureLiveText(merged, null, measureOverride ?? null);
  const height = Math.min(MAX_FRAME_EXTENT, Math.max(1, Math.round(measured.height * 100) / 100));
  const next: LayerPatch = { ...patch };
  let changed = false;
  if (Math.abs(height - merged.height) >= 0.005) {
    next.height = height;
    changed = true;
  }
  if (merged.textStyle?.writingMode === 'vertical') {
    const width = Math.min(MAX_FRAME_EXTENT, Math.max(1, Math.round(measured.width * 100) / 100));
    if (width > merged.width + 0.005) {
      next.width = width;
      changed = true;
    }
  }
  return changed ? next : patch;
}

function boundsOf(measurement: LiveTextMeasurement): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const { layout, visibleLines, visibleColumns } = measurement;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const extend = (x: number, y: number, w: number, h: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x + w);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y + h);
  };
  if (layout.writingMode === 'vertical') {
    for (const { column } of visibleColumns) {
      if (!column.lines.length) continue;
      extend(column.x, column.y, column.width, column.height);
    }
  } else {
    for (const line of visibleLines) {
      if (!line.text) continue;
      extend(line.x, line.y, line.width, layout.lineHeight);
    }
  }
  if (!Number.isFinite(minX))
    return { x: 0, y: 0, width: layout.contentWidth, height: layout.contentHeight };
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * CSS 线性渐变角度惯例：0deg 自下而上，90deg 从左到右（与面板滑杆一致）。
 * 返回 SVG userSpaceOnUse 的渐变轴线端点。
 */
function gradientVector(
  bounds: { x: number; y: number; width: number; height: number },
  angle: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const half = (Math.abs(bounds.width * dx) + Math.abs(bounds.height * dy)) / 2;
  return {
    x1: cx - dx * half,
    y1: cy - dy * half,
    x2: cx + dx * half,
    y2: cy + dy * half,
  };
}

function num(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000) / 1000;
}

/** 面板预设卡复用同一份 CSS 渐变串，保证卡面预览与画布画法一致。 */
export function gradientCss(gradient: PageTextGradient): string {
  const stops = [...gradient.stops]
    .sort((a, b) => a.offset - b.offset)
    .map((stop) => stop.color + ' ' + num(stop.offset * 100) + '%')
    .join(', ');
  return 'linear-gradient(' + num(gradient.angle) + 'deg, ' + stops + ')';
}

export type LiveTextEditorSlot = { layerId: string; element: ReactNode };

export type LiveTextRendererProps = {
  layer: Layer;
  /** 行内编辑草稿；与 `layer.text` 同源布局，提交后才写回工程。 */
  draftText?: string | null;
  /** 测试/宿主注入的测量函数；缺省使用真实浏览器 Canvas。 */
  measure?: TextMeasure | null;
  /**
   * 时序采样器给出的逐字/逐行显现进度（M3.2）。缺省或进度为 1 时完全走
   * M3.1 的原始艺术字路径，因此静态大文本不会凭空多出每字一个节点。
   */
  textProgress?: LayerAnimationTextProgress | null;
};

type RevealNode = {
  /** 单元序号；字素模式下是本节点第一个字素，逐行模式是行序号。 */
  start: number;
  /** 逐行模式直接写在此 <text> 上；字素模式固定为 1。 */
  opacity: number;
  units: Array<{ text: string; opacity: number }>;
};

/**
 * 把显现比例映射成每个单元的透明度。softness 是单元间的柔滑宽度（0 为
 * 硬切），因此 typewriter 恒定硬切、text-fade-char/text-line 只软边界。
 */
function revealAlphas(
  total: number,
  progress: number,
  softness: number,
  phase: 'enter' | 'exit' = 'enter',
): number[] {
  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 1;
  const revealed = clamped * total;
  const soft = Number.isFinite(softness) ? Math.max(0, softness) : 0;
  const hardCount = phase === 'exit' ? Math.ceil(revealed - 1e-9) : Math.floor(revealed + 1e-9);
  const alphas: number[] = [];
  for (let index = 0; index < total; index += 1) {
    if (soft <= 0) alphas.push(index < hardCount ? 1 : 0);
    else alphas.push(Math.max(0, Math.min(1, (revealed - index) / soft)));
  }
  return alphas;
}

/**
 * 页面文字的唯一 SVG 渲染入口。保留 `.text-content` 容器与可访问正文，
 * 图层外层属性由 `Scene` 统一持有。
 */
export function LiveTextRenderer({
  layer,
  draftText = null,
  measure,
  textProgress = null,
}: LiveTextRendererProps) {
  const rawId = useId();
  const idBase = 'lt_' + rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const gradientId = idBase + '_gradient';
  const shadowId = idBase + '_shadow';
  const clipId = idBase + '_clip';
  const measurement = useMemo(
    () => (layer.type === 'text' ? measureLiveText(layer, draftText, measure ?? null) : null),
    [layer, draftText, measure],
  );
  if (!measurement) return null;
  const { style, layout, mode } = measurement;
  const gradient = style.gradient;
  const shadow: PageTextShadow | null = style.shadow;
  const box: PageTextBox | null = style.box;
  const stroke =
    style.strokeColor && style.strokeWidth > 0
      ? { color: style.strokeColor, width: style.strokeWidth }
      : null;
  const fill = gradient ? 'url(#' + gradientId + ')' : style.color;
  const paint: SVGProps<SVGTextElement> = {
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    letterSpacing: style.letterSpacing || undefined,
    paintOrder: stroke ? 'stroke fill' : undefined,
    stroke: stroke?.color,
    strokeWidth: stroke?.width,
    strokeLinejoin: stroke ? 'round' : undefined,
    filter: shadow ? 'url(#' + shadowId + ')' : undefined,
    fill,
  };
  const textLabel = draftText ?? layer.text ?? '';
  const bounds = gradient ? boundsOf(measurement) : null;
  const vector = gradient && bounds ? gradientVector(bounds, gradient.angle) : null;
  const vertical = layout.writingMode === 'vertical';
  // Reveal only while the preset is mid-flight; progress 1 is the ordinary
  // M3.1 path (one <text> per line/column) so static text never explodes into
  // one node per grapheme.
  const reveal =
    textProgress && Number.isFinite(textProgress.progress) && textProgress.progress < 1
      ? textProgress
      : null;
  const revealNodes = new Map<number, RevealNode>();
  if (reveal) {
    const nodeTexts = vertical
      ? measurement.visibleColumns.map((entry) => entry.text)
      : measurement.visibleLines.filter((line) => line.text).map((line) => line.text);
    const nodeKeys = vertical
      ? measurement.visibleColumns.map((entry) => entry.column.index)
      : measurement.visibleLines.filter((line) => line.text).map((line) => line.index);
    const unitTexts = nodeTexts.map((text) =>
      reveal.mode === 'text-line' ? [text] : segmentTextGraphemes(text),
    );
    const total = unitTexts.reduce((sum, units) => sum + units.length, 0);
    const alphas = revealAlphas(
      total,
      reveal.progress,
      reveal.mode === 'typewriter' ? 0 : reveal.softness,
      reveal.phase,
    );
    let cursor = 0;
    nodeKeys.forEach((key, nodeIndex) => {
      const units = unitTexts[nodeIndex].map((text) => {
        const opacity = alphas[cursor] ?? 0;
        cursor += 1;
        return { text, opacity };
      });
      revealNodes.set(key, {
        start: cursor - units.length,
        opacity: reveal.mode === 'text-line' ? (units[0]?.opacity ?? 0) : 1,
        units,
      });
    });
  }
  const boxOpacity =
    reveal && reveal.progress <= 0.001
      ? 0
      : reveal && reveal.progress < 0.15
        ? reveal.progress / 0.15
        : undefined;
  const boxStroke = box?.stroke
    ? Math.min(box.strokeWidth, measurement.width / 2, measurement.height / 2)
    : 0;
  const inset = boxStroke / 2;
  const radius = box
    ? Math.max(0, Math.min(box.radius, measurement.width / 2, measurement.height / 2) - inset)
    : 0;
  const shadowPadding = shadow
    ? Math.ceil(
        1 +
          Math.max(Math.abs(shadow.offsetX), Math.abs(shadow.offsetY)) +
          shadow.blur * 1.5 +
          (stroke?.width ?? 0),
      )
    : 0;
  const outerPad = Math.max(shadowPadding, Math.ceil(stroke?.width ?? 0) + 2);
  const clipAreaOverflow =
    mode !== 'point' &&
    (layout.truncated ||
      layout.minHeight > measurement.height + 0.5 ||
      layout.contentWidth > measurement.width + 0.5);
  const textNodes = vertical
    ? measurement.visibleColumns.map(({ column, text }) => {
        const node = revealNodes.get(column.index);
        return (
          <text
            key={'col-' + column.index}
            data-text-column={column.index}
            data-text-unit={node && reveal?.mode === 'text-line' ? node.start : undefined}
            opacity={node ? node.opacity : undefined}
            x={num(column.x + column.width / 2)}
            y={num(column.y)}
            style={{ writingMode: 'vertical-rl' }}
            textAnchor="start"
            dominantBaseline="central"
            xmlSpace="preserve"
            {...paint}
          >
            {node && reveal?.mode !== 'text-line'
              ? node.units.map((unit, index) => (
                  <tspan key={index} data-text-unit={node.start + index} opacity={unit.opacity}>
                    {unit.text}
                  </tspan>
                ))
              : text}
          </text>
        );
      })
    : measurement.visibleLines.map((line) => {
        if (!line.text) return null;
        const node = revealNodes.get(line.index);
        return (
          <text
            key={'line-' + line.index}
            data-text-line={line.index}
            data-text-unit={node && reveal?.mode === 'text-line' ? node.start : undefined}
            opacity={node ? node.opacity : undefined}
            x={num(line.x)}
            y={num(line.y + measurement.baseline)}
            xmlSpace="preserve"
            {...paint}
          >
            {node && reveal?.mode !== 'text-line'
              ? node.units.map((unit, index) => (
                  <tspan key={index} data-text-unit={node.start + index} opacity={unit.opacity}>
                    {unit.text}
                  </tspan>
                ))
              : line.text}
          </text>
        );
      });
  return (
    <div
      className={'text-content live-text-content' + (mode === 'point' ? ' live-text-auto' : '')}
      data-live-text={mode}
    >
      <svg
        className="live-text-svg"
        width={measurement.width}
        height={measurement.height}
        viewBox={'0 0 ' + measurement.width + ' ' + measurement.height}
        role="img"
        aria-label={textLabel || undefined}
        data-live-text-mode={mode}
        data-text-reveal={reveal ? reveal.mode : undefined}
      >
        {(gradient || shadow || clipAreaOverflow) && (
          <defs>
            {gradient && vector ? (
              <linearGradient
                id={gradientId}
                gradientUnits="userSpaceOnUse"
                x1={num(vector.x1)}
                y1={num(vector.y1)}
                x2={num(vector.x2)}
                y2={num(vector.y2)}
              >
                {gradient.stops.map((stop, index) => (
                  <stop
                    key={index}
                    offset={num(stop.offset)}
                    stopColor={stop.color}
                    data-gradient-stop={index}
                  />
                ))}
              </linearGradient>
            ) : null}
            {shadow ? (
              <filter
                id={shadowId}
                filterUnits="userSpaceOnUse"
                x={-shadowPadding}
                y={-shadowPadding}
                width={measurement.width + shadowPadding * 2}
                height={measurement.height + shadowPadding * 2}
                colorInterpolationFilters="sRGB"
              >
                <feDropShadow
                  dx={num(shadow.offsetX)}
                  dy={num(shadow.offsetY)}
                  stdDeviation={num(Math.max(0, shadow.blur) / 2)}
                  floodColor={shadow.color}
                  floodOpacity={1}
                />
              </filter>
            ) : null}
            {clipAreaOverflow ? (
              <clipPath id={clipId}>
                <rect
                  x={-outerPad}
                  y={-outerPad}
                  width={measurement.width + outerPad * 2}
                  height={measurement.height + outerPad}
                />
              </clipPath>
            ) : null}
          </defs>
        )}
        {box ? (
          <rect
            data-text-box="true"
            opacity={boxOpacity}
            x={inset}
            y={inset}
            width={measurement.width - boxStroke}
            height={measurement.height - boxStroke}
            rx={num(radius)}
            ry={num(radius)}
            fill={box.fill ?? 'none'}
            stroke={boxStroke > 0 ? (box.stroke ?? undefined) : 'none'}
            strokeWidth={boxStroke}
          />
        ) : null}
        {clipAreaOverflow ? <g clipPath={'url(#' + clipId + ')'}>{textNodes}</g> : textNodes}
      </svg>
    </div>
  );
}
