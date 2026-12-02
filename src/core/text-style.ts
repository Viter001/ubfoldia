import { z } from 'zod';

/**
 * 共享静态文字样式（docs/design/asset-studio.md §3.4）。
 *
 * 「素材处理」的静态文字层与后续「页面编辑」的活文字共用同一结构，保证
 * 字号、行距、描边、投影与底框在两条工作流中的含义一致。本模块只包含
 * schema、默认值与 Canvas 绘制辅助，不依赖 Electron 或 React。
 */
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);

export const sharedTextStyleSchema = z
  .object({
    text: z.string().max(10000),
    /** 字体回退链；例如 `system-ui, "Microsoft YaHei", sans-serif`。 */
    fontFamily: z.string().min(1).max(200),
    fontSize: z.number().finite().min(1).max(500),
    fontWeight: z.enum(['normal', 'bold']),
    color: hex,
    align: z.enum(['left', 'center', 'right']),
    /** 行高倍数（相对字号）。 */
    lineHeight: z.number().finite().min(0.5).max(5),
    /** 字间距，单位 px。 */
    letterSpacing: z.number().finite().min(-10).max(100),
    strokeColor: hex.nullable(),
    strokeWidth: z.number().finite().min(0).max(24),
    shadow: z
      .object({
        color: hex,
        blur: z.number().finite().min(0).max(128),
        offsetX: z.number().finite().min(-128).max(128),
        offsetY: z.number().finite().min(-128).max(128),
      })
      .strict()
      .nullable(),
    /** 可选的简易底框（牌匾 / 标签 / 对白框）。 */
    box: z
      .object({
        fill: hex.nullable(),
        stroke: hex.nullable(),
        strokeWidth: z.number().finite().min(0).max(24),
        radius: z.number().finite().min(0).max(256),
        paddingX: z.number().finite().min(0).max(256),
        paddingY: z.number().finite().min(0).max(256),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type SharedTextStyle = z.infer<typeof sharedTextStyleSchema>;

/** 默认形态：每页可直接落一个可读的中性色标题。 */
export function defaultTextStyle(): SharedTextStyle {
  return {
    text: '文字',
    fontFamily: 'system-ui, "Microsoft YaHei", "PingFang SC", sans-serif',
    fontSize: 48,
    fontWeight: 'normal',
    color: '#222222',
    align: 'left',
    lineHeight: 1.35,
    letterSpacing: 0,
    strokeColor: null,
    strokeWidth: 0,
    shadow: null,
    box: null,
  };
}

/** 深合并只覆盖一层可选项（shadow / box 传入对象时整体替换）。 */
export function createTextStyle(overrides: Partial<SharedTextStyle> = {}): SharedTextStyle {
  return sharedTextStyleSchema.parse({ ...defaultTextStyle(), ...overrides });
}

/** Canvas 的 font 简写；字号为 0 时退到 1px，避免浏览器忽略整条声明。 */
export function textFont(style: SharedTextStyle): string {
  const size = Math.max(1, style.fontSize);
  const weight = style.fontWeight === 'bold' ? 700 : 400;
  return weight + ' ' + size + 'px ' + style.fontFamily;
}

export function textLineHeight(style: SharedTextStyle): number {
  return Math.max(1, style.fontSize * style.lineHeight);
}

/** 文字框内边距；没有底框时贴着图层包围盒排版。 */
export function textPadding(style: SharedTextStyle): { x: number; y: number } {
  return style.box ? { x: style.box.paddingX, y: style.box.paddingY } : { x: 0, y: 0 };
}

export type TextLine = { text: string; width: number };

/**
 * 以字符宽度回调做贪心换行：CJK 逐字断行，拉丁词优先在空格处折行。
 * 纯函数，不依赖 Canvas，便于单测；空行保留，尾随空白不参与测量。
 */
export function wrapTextLines(
  text: string,
  maxWidth: number,
  measure: (value: string) => number,
): TextLine[] {
  const limit = Number.isFinite(maxWidth) ? Math.max(1, maxWidth) : Number.POSITIVE_INFINITY;
  const result: TextLine[] = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) {
      result.push({ text: '', width: 0 });
      continue;
    }
    let start = 0;
    while (start < paragraph.length) {
      let end = start;
      let lastBreak = -1;
      let width = 0;
      while (end < paragraph.length) {
        const next = paragraph[end];
        const candidate = paragraph.slice(start, end + 1);
        const candidateWidth = measure(candidate);
        // 记住最近一个可折行位置：空格之后，或 CJK/标点之间的字符边界。
        if (next === ' ' || next === '\t') lastBreak = end + 1;
        if (candidateWidth > limit && end > start) {
          width = measure(paragraph.slice(start, end));
          // 拉丁单词中间不硬切：回退到最近空格；过长的无空格串才逐字断。
          if (lastBreak > start && lastBreak < end) {
            width = measure(paragraph.slice(start, lastBreak));
            end = lastBreak;
          }
          break;
        }
        width = candidateWidth;
        end += 1;
      }
      if (end <= start) end = Math.min(paragraph.length, start + 1);
      const line = paragraph.slice(start, end);
      // 段尾空白不显示，但保留在原文里以免拼接错误。
      result.push({ text: line.replace(/[ \t]+$/, ''), width });
      start = end;
      while (start < paragraph.length && paragraph[start] === ' ') start += 1;
    }
  }
  if (!result.length) result.push({ text: '', width: 0 });
  return result;
}

export type TextFrame = { x: number; y: number; width: number; height: number };

/** 按样式测量整个文字层（不绘制），用于命中测试与属性面板。 */
export function measureSharedText(
  ctx: CanvasRenderingContext2D,
  style: SharedTextStyle,
  frame: Pick<TextFrame, 'width' | 'height'>,
): { lines: TextLine[]; width: number; height: number; padding: { x: number; y: number } } {
  const padding = textPadding(style);
  const maxWidth = Math.max(1, frame.width - padding.x * 2);
  const previousFont = ctx.font;
  ctx.font = textFont(style);
  const lines = wrapTextLines(style.text, maxWidth, (value) => ctx.measureText(value).width);
  ctx.font = previousFont;
  const width = lines.reduce((max, line) => Math.max(max, line.width), 0) + padding.x * 2;
  const height = lines.length * textLineHeight(style) + padding.y * 2;
  return { lines, width, height, padding };
}

/**
 * 绘制静态文字层。所有坐标以图层包围盒为准，左上角对齐；底框先画，文字
 * 之后绘制；stroke 只在 strokeColor 非空且 strokeWidth > 0 时描边。
 * letterSpacing 使用 Chromium 的 Canvas 扩展（自动渲染逐字间距）。
 */
export function drawSharedText(
  ctx: CanvasRenderingContext2D,
  style: SharedTextStyle,
  frame: TextFrame,
): void {
  const padding = textPadding(style);
  const lineHeight = textLineHeight(style);
  const maxWidth = Math.max(1, frame.width - padding.x * 2);
  ctx.save();
  try {
    ctx.font = textFont(style);
    ctx.textBaseline = 'top';
    ctx.textAlign = style.align;
    if ('letterSpacing' in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing =
        style.letterSpacing + 'px';
    }
    if (style.box) {
      const box = style.box;
      const radius = Math.min(box.radius, frame.width / 2, frame.height / 2);
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function')
        ctx.roundRect(frame.x, frame.y, frame.width, frame.height, radius);
      else ctx.rect(frame.x, frame.y, frame.width, frame.height);
      if (box.fill) {
        ctx.fillStyle = box.fill;
        ctx.fill();
      }
      if (box.stroke && box.strokeWidth > 0) {
        ctx.lineWidth = box.strokeWidth;
        ctx.strokeStyle = box.stroke;
        ctx.stroke();
      }
    }
    const lines = wrapTextLines(style.text, maxWidth, (value) => ctx.measureText(value).width);
    const textLeft = frame.x + padding.x;
    const textWidth = Math.max(1, frame.width - padding.x * 2);
    const anchor =
      style.align === 'center'
        ? textLeft + textWidth / 2
        : style.align === 'right'
          ? textLeft + textWidth
          : textLeft;
    ctx.textAlign = style.align;
    for (const [index, line] of lines.entries()) {
      if (!line.text) continue;
      const y = frame.y + padding.y + index * lineHeight;
      if (style.shadow) {
        ctx.save();
        ctx.shadowColor = style.shadow.color;
        ctx.shadowBlur = style.shadow.blur;
        ctx.shadowOffsetX = style.shadow.offsetX;
        ctx.shadowOffsetY = style.shadow.offsetY;
        ctx.fillStyle = style.color;
        ctx.fillText(line.text, anchor, y, textWidth);
        ctx.restore();
      } else {
        ctx.fillStyle = style.color;
        ctx.fillText(line.text, anchor, y, textWidth);
      }
      if (style.strokeColor && style.strokeWidth > 0) {
        ctx.lineWidth = style.strokeWidth;
        ctx.strokeStyle = style.strokeColor;
        ctx.lineJoin = 'round';
        ctx.strokeText(line.text, anchor, y, textWidth);
      }
    }
  } finally {
    ctx.restore();
  }
}
