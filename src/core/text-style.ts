import { z } from 'zod';

/**
 * 共享静态文字样式（docs/design/asset-studio.md §3.4）。
 *
 * 「素材处理」的静态文字层与后续「页面编辑」的活文字共用同一结构，保证
 * 字号、行距、描边、投影与底框在两条工作流中的含义一致。本模块只包含
 * schema、默认值与 Canvas 绘制辅助，不依赖 Electron 或 React。
 */
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);

/**
 * 「页面编辑」活文字（docs/design/workspaces/page/text-and-motion.md §2.2）。
 *
 * Layer 顶层继续唯一持有 text / fontSize / color / align；textStyle 只承载
 * 增量艺术字与排版字段，缺省时完全沿用旧字段，旧工程不会回填任何值。
 * 全部字段可选，因此「没有 textStyle」与「textStyle: {}」都合法，前者才是旧数据形态。
 */
export const PAGE_TEXT_DEFAULT_LINE_HEIGHT = 1.5;
export const PAGE_TEXT_DEFAULT_FONT_SIZE = 40;
export const MAX_PAGE_TEXT_LENGTH = 100000;

/** 6 套跨平台安全字体族；id 稳定，供面板回显与预设引用。 */
export const PAGE_FONT_FAMILIES = [
  {
    id: 'sans',
    name: '黑体无衬线',
    stack:
      '"Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif',
  },
  {
    id: 'serif',
    name: '宋体衬线',
    stack: '"Songti SC", SimSun, "Noto Serif SC", Georgia, serif',
  },
  {
    id: 'kai',
    name: '楷体手写',
    stack: 'KaiTi, "Kaiti SC", STKaiti, "Noto Serif SC", serif',
  },
  {
    id: 'round',
    name: '圆体柔和',
    stack: '"Yuanti SC", "Microsoft YaHei", "PingFang SC", sans-serif',
  },
  {
    id: 'display',
    name: '粗标题黑',
    stack: '"Arial Black", Impact, "Microsoft YaHei", "PingFang SC", sans-serif',
  },
  {
    id: 'mono',
    name: '等宽终端',
    stack: 'ui-monospace, "Cascadia Mono", Consolas, "Noto Sans Mono CJK SC", monospace',
  },
] as const;

export type PageFontFamilyPreset = (typeof PAGE_FONT_FAMILIES)[number];
export type PageFontFamilyId = PageFontFamilyPreset['id'];

/** 旧页面编辑器和阅读器的文字字体回退顺序。 */
export const DEFAULT_PAGE_TEXT_FONT_FAMILY = PAGE_FONT_FAMILIES[0].stack;

/** 字体回退链只接受字母、数字、空格、引号、逗号与安全标点，杜绝 CSS 注入。 */
const FONT_FAMILY_CHARSET = /^[\p{L}\p{N}\p{M} "'\-._,]+$/u;

/**
 * 安全解析字体回退链：空值、超长、控制字符、分号/括号/花括号等注入片段以及
 * 空字体段一律回退到缺省字体栈，保证编辑器/预览/导出三端不会带出意外 CSS。
 */
export function safeFontFamilyStack(value: string | null | undefined): string {
  if (typeof value !== 'string') return DEFAULT_PAGE_TEXT_FONT_FAMILY;
  const stack = value.trim();
  if (!stack || stack.length > 200) return DEFAULT_PAGE_TEXT_FONT_FAMILY;
  if (!FONT_FAMILY_CHARSET.test(stack)) return DEFAULT_PAGE_TEXT_FONT_FAMILY;
  let single = 0;
  let double = 0;
  for (const char of stack) {
    if (char === "'") single += 1;
    else if (char === '"') double += 1;
  }
  if (single % 2 !== 0 || double % 2 !== 0) return DEFAULT_PAGE_TEXT_FONT_FAMILY;
  for (const part of stack.split(',')) if (!part.trim()) return DEFAULT_PAGE_TEXT_FONT_FAMILY;
  return stack;
}

const textShadowSchema = z
  .object({
    color: hex,
    blur: z.number().finite().min(0).max(128),
    offsetX: z.number().finite().min(-128).max(128),
    offsetY: z.number().finite().min(-128).max(128),
  })
  .strict();

const textBoxSchema = z
  .object({
    fill: hex.nullable(),
    stroke: hex.nullable(),
    strokeWidth: z.number().finite().min(0).max(24),
    radius: z.number().finite().min(0).max(256),
    paddingX: z.number().finite().min(0).max(256),
    paddingY: z.number().finite().min(0).max(256),
  })
  .strict();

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
    shadow: textShadowSchema.nullable(),
    /** 可选的简易底框（牌匾 / 标签 / 对白框）。 */
    box: textBoxSchema.nullable(),
  })
  .strict();

export type SharedTextStyle = z.infer<typeof sharedTextStyleSchema>;

const gradientStopSchema = z
  .object({
    /** 0..1 的停靠位置。 */
    offset: z.number().finite().min(0).max(1),
    color: hex,
  })
  .strict();

/** 线性渐变填充：有限角度 + 2..16 个按 offset 非递减排列的十六进制色 stops。 */
export const pageTextGradientSchema = z
  .object({
    angle: z.number().finite(),
    stops: z.array(gradientStopSchema).min(2).max(16),
  })
  .strict()
  .superRefine((value, ctx) => {
    let previous = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < value.stops.length; index += 1) {
      const stop = value.stops[index];
      if (stop.offset < previous - 1e-9)
        ctx.addIssue({
          code: 'custom',
          path: ['stops', index, 'offset'],
          message: 'GRADIENT_STOP_ORDER',
        });
      previous = stop.offset;
    }
  });

export type PageTextGradient = z.infer<typeof pageTextGradientSchema>;
export type PageTextShadow = z.infer<typeof textShadowSchema>;
export type PageTextBox = z.infer<typeof textBoxSchema>;
export type PageTextWritingMode = 'horizontal' | 'vertical';
export type PageTextFrameMode = 'point' | 'area';
export type PageTextAlign = 'left' | 'center' | 'right';

/** 增量艺术字/排版字段；不含 Layer 顶层的 text / fontSize / color / align。 */
export const pageTextStyleSchema = z
  .object({
    /** 自定义回退链；渲染前经 safeFontFamilyStack 归一。 */
    fontFamily: z.string().min(1).max(200).optional(),
    fontWeight: z.enum(['normal', 'bold']).optional(),
    fontStyle: z.enum(['normal', 'italic']).optional(),
    lineHeight: z.number().finite().min(0.5).max(5).optional(),
    letterSpacing: z.number().finite().min(-10).max(100).optional(),
    writingMode: z.enum(['horizontal', 'vertical']).optional(),
    /** T 工具创建来源：点文字或拖拽区域文字；旧图层不回填。 */
    frameMode: z.enum(['point', 'area']).optional(),
    gradient: pageTextGradientSchema.nullable().optional(),
    strokeColor: hex.nullable().optional(),
    strokeWidth: z.number().finite().min(0).max(24).optional(),
    shadow: textShadowSchema.nullable().optional(),
    box: textBoxSchema.nullable().optional(),
    /** 最近套用的艺术字预设 id，便于面板高亮回显。 */
    presetId: z.string().min(1).max(80).nullable().optional(),
  })
  .strict();

export type PageTextStyle = z.infer<typeof pageTextStyleSchema>;

/** 旧数据等价形态：没有任何增量字段。 */
export function defaultPageTextStyle(): PageTextStyle {
  return {};
}

export function createPageTextStyle(overrides: PageTextStyle = {}): PageTextStyle {
  return pageTextStyleSchema.parse({ ...overrides });
}

/** 字号缺省/越界兼容：旧图层或新文字框统一按 1..500 收敛，缺省 40。 */
export function pageTextFontSize(fontSize: number | null | undefined): number {
  if (typeof fontSize !== 'number' || !Number.isFinite(fontSize))
    return PAGE_TEXT_DEFAULT_FONT_SIZE;
  return Math.min(500, Math.max(1, fontSize));
}

/** 渲染基线（Layer 四个顶层字段 + 增量样式）；B/C 可据此直接绘制。 */
export type PageTextBase = {
  text: string;
  fontSize: number;
  color: string;
  align: PageTextAlign;
};

export type ResolvedPageTextStyle = SharedTextStyle & {
  fontStyle: 'normal' | 'italic';
  writingMode: PageTextWritingMode;
  gradient: PageTextGradient | null;
  presetId: string | null;
  frameMode: PageTextFrameMode | null;
};

/**
 * 合并 Layer 顶层字段与可空 textStyle：保持旧页面的字体与行高，
 * 不向工程数据写入任何字段（旧图层零回填）。
 */
export function resolvePageTextStyle(
  textStyle: PageTextStyle | null | undefined,
  base: PageTextBase,
): ResolvedPageTextStyle {
  const fallback = defaultTextStyle();
  return {
    text: base.text,
    fontFamily: safeFontFamilyStack(textStyle?.fontFamily),
    fontSize: pageTextFontSize(base.fontSize),
    fontWeight: textStyle?.fontWeight ?? fallback.fontWeight,
    color: base.color,
    align: base.align,
    lineHeight: textStyle?.lineHeight ?? PAGE_TEXT_DEFAULT_LINE_HEIGHT,
    letterSpacing: textStyle?.letterSpacing ?? fallback.letterSpacing,
    strokeColor: textStyle?.strokeColor ?? null,
    strokeWidth: textStyle?.strokeWidth ?? 0,
    shadow: textStyle?.shadow ?? null,
    box: textStyle?.box ?? null,
    fontStyle: textStyle?.fontStyle ?? 'normal',
    writingMode: textStyle?.writingMode ?? 'horizontal',
    gradient: textStyle?.gradient ?? null,
    presetId: textStyle?.presetId ?? null,
    frameMode: textStyle?.frameMode ?? null,
  };
}

/** Canvas/svg font 简写；在素材处理 textFont 的基础上补斜体。 */
export function resolvedTextFont(style: ResolvedPageTextStyle): string {
  const size = Math.max(1, style.fontSize);
  const weight = style.fontWeight === 'bold' ? 700 : 400;
  const slant = style.fontStyle === 'italic' ? 'italic ' : '';
  return slant + weight + ' ' + size + 'px ' + safeFontFamilyStack(style.fontFamily);
}

/** 艺术字预设：只显式描述 color 与增量样式，文字/字号/对齐/横竖由应用时保留。 */
export type PageTextPreset = {
  id: string;
  name: string;
  color: string;
  textStyle: PageTextStyle;
};

/**
 * 6 套绘本高频艺术字；id 稳定（面板回显、导出、后续 B/C 预设卡共用），
 * 新增预设只追加不改 id。预设不写 writingMode / frameMode / 文字内容。
 */
export const PAGE_TEXT_PRESETS: readonly PageTextPreset[] = [
  {
    id: 'gilt-title',
    name: '鎏金绘本标题',
    color: '#f3c76b',
    textStyle: {
      fontFamily: '"Songti SC", SimSun, "Noto Serif SC", Georgia, serif',
      fontWeight: 'bold',
      lineHeight: 1.2,
      letterSpacing: 2,
      gradient: {
        angle: 90,
        stops: [
          { offset: 0, color: '#fff3b0' },
          { offset: 0.45, color: '#f6c344' },
          { offset: 1, color: '#a06a1f' },
        ],
      },
      strokeColor: '#4a2c0a',
      strokeWidth: 3,
      shadow: { color: '#2b1a06', blur: 12, offsetX: 0, offsetY: 4 },
    },
  },
  {
    id: 'sticker-outline',
    name: '贴纸粗白边',
    color: '#ffffff',
    textStyle: {
      fontWeight: 'bold',
      lineHeight: 1.25,
      strokeColor: '#22313f',
      strokeWidth: 8,
      shadow: { color: '#1b2530', blur: 6, offsetX: 0, offsetY: 3 },
    },
  },
  {
    id: 'ink-paper-kai',
    name: '暖墨宣纸楷',
    color: '#3b2a1e',
    textStyle: {
      fontFamily: 'KaiTi, "Kaiti SC", STKaiti, "Noto Serif SC", serif',
      lineHeight: 1.5,
      letterSpacing: 1,
      shadow: { color: '#8a6b4a', blur: 4, offsetX: 0, offsetY: 2 },
      box: {
        fill: '#f6efe1',
        stroke: '#c9b18c',
        strokeWidth: 1,
        radius: 6,
        paddingX: 18,
        paddingY: 10,
      },
    },
  },
  {
    id: 'neon-night',
    name: '深夜霓虹发光',
    color: '#7df9ff',
    textStyle: {
      fontWeight: 'bold',
      letterSpacing: 3,
      gradient: {
        angle: 0,
        stops: [
          { offset: 0, color: '#a5f3ff' },
          { offset: 1, color: '#22d3ee' },
        ],
      },
      strokeColor: '#062a3c',
      strokeWidth: 2,
      shadow: { color: '#22d3ee', blur: 24, offsetX: 0, offsetY: 0 },
    },
  },
  {
    id: 'retro-newspaper',
    name: '复古报刊底框',
    color: '#2a2118',
    textStyle: {
      fontFamily: '"Songti SC", SimSun, "Noto Serif SC", Georgia, serif',
      fontWeight: 'bold',
      lineHeight: 1.3,
      box: {
        fill: '#efe3c8',
        stroke: '#2a2118',
        strokeWidth: 2,
        radius: 0,
        paddingX: 16,
        paddingY: 8,
      },
    },
  },
  {
    id: 'handbook-tape',
    name: '柔和手账标',
    color: '#5b4636',
    textStyle: {
      fontFamily: '"Yuanti SC", "Microsoft YaHei", "PingFang SC", sans-serif',
      lineHeight: 1.4,
      letterSpacing: 1,
      shadow: { color: '#d9c9a3', blur: 8, offsetX: 0, offsetY: 3 },
      box: {
        fill: '#fff6cf',
        stroke: null,
        strokeWidth: 0,
        radius: 12,
        paddingX: 12,
        paddingY: 6,
      },
    },
  },
];

export function findPageTextPreset(id: string | null | undefined): PageTextPreset | undefined {
  if (!id) return undefined;
  return PAGE_TEXT_PRESETS.find((preset) => preset.id === id);
}

export type PageTextPresetPatch = { color: string; textStyle: PageTextStyle };

/**
 * 生成可交给 layer.patch 的单步补丁：保留既有 writingMode / frameMode，
 * 只覆盖颜色与被预设显式声明的增量样式，并回填 presetId。
 */
export function applyPageTextPreset(
  id: string,
  current?: PageTextStyle | null,
): PageTextPresetPatch | null {
  const preset = findPageTextPreset(id);
  if (!preset) return null;
  const textStyle = createPageTextStyle({
    ...preset.textStyle,
    ...(current?.writingMode ? { writingMode: current.writingMode } : {}),
    ...(current?.frameMode ? { frameMode: current.frameMode } : {}),
    presetId: preset.id,
  });
  return { color: preset.color, textStyle };
}

/** 默认形态：每页可直接落一个可读的中性色标题。 */
export function defaultTextStyle(): SharedTextStyle {
  return {
    text: '文字',
    fontFamily: DEFAULT_PAGE_TEXT_FONT_FAMILY,
    fontSize: 48,
    fontWeight: 'normal',
    color: '#222222',
    align: 'left',
    lineHeight: PAGE_TEXT_DEFAULT_LINE_HEIGHT,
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

/* ------------------------------------------------------------------------- *
 * 纯排版内核（layoutPageText）
 *
 * 与素材处理的 Canvas 渲染互不影响：这里只把文案折成可画的段/行/列坐标。
 * 断行规则与 wrapTextLines 一致（CJK 逐字、拉丁词优先空格折行、保留空行），
 * 但按 Unicode 字素推进并使用前缀宽度，避免 UTF-16 拦腰截断与 O(n²) 测量。
 * ------------------------------------------------------------------------- */

/** The largest legal text can consist entirely of explicit line breaks. */
const MAX_PAGE_TEXT_LINES = MAX_PAGE_TEXT_LENGTH + 1;

type GraphemeSegmenter = {
  segment(input: string): Iterable<{ segment: string }>;
};

let cachedSegmenter: GraphemeSegmenter | null | undefined;

function graphemeSegmenter(): GraphemeSegmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  try {
    const Segmenter = (
      Intl as unknown as {
        Segmenter?: new (
          locale?: string,
          options?: { granularity: 'grapheme' },
        ) => GraphemeSegmenter;
      }
    ).Segmenter;
    cachedSegmenter = Segmenter ? new Segmenter('zh', { granularity: 'grapheme' }) : null;
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

/** 按 Unicode 字素切分；Intl.Segmenter 不可用时退回码点切分（仍不劈代理对）。 */
export function segmentTextGraphemes(text: string): string[] {
  const segmenter = graphemeSegmenter();
  if (segmenter) return Array.from(segmenter.segment(text), (part) => part.segment);
  return Array.from(text);
}

/**
 * 无测量回调时的保守字宽估算：CJK/emoji 按一个字号宽，拉丁按窄/宽字符区分。
 * 只用于纯函数排版；编辑器/预览可注入真实 Canvas 测量结果。
 */
export function approximateTextAdvance(value: string, fontSize: number, vertical = false): number {
  const size = Math.max(1, fontSize);
  const graphemes = segmentTextGraphemes(value);
  if (vertical) return graphemes.length * size;
  let width = 0;
  for (const grapheme of graphemes) {
    const code = grapheme.codePointAt(0) ?? 0;
    if (grapheme === ' ' || grapheme === '\t') width += size * 0.3;
    else if (grapheme.length > 2 || code >= 0x2e80 || code >= 0x1f300) width += size;
    else if (/[iIl1.,'!|]/.test(grapheme)) width += size * 0.34;
    else if (/[A-Z0-9]/.test(grapheme)) width += size * 0.66;
    else width += size * 0.56;
  }
  return width;
}

export type PageTextLayoutInput = {
  text: string;
  fontSize: number;
  style?: PageTextStyle | null;
  /** 逻辑内容宽（图层包围盒宽；底框 padding 在其内扣除）。 */
  width: number;
  /** 逻辑内容高；竖排用它限制列长，点文字可省略（单列）。 */
  height?: number;
  align?: PageTextAlign;
  /**
   * 可注入的测量函数：返回给定字符串沿书写方向的自然推进量
   * （横排为宽、竖排为高），字距由 layoutPageText 叠加。
   */
  measure?: (value: string) => number;
};

export type PageTextLine = {
  text: string;
  width: number;
  x: number;
  y: number;
  index: number;
  /** 原段落序号（\n 分段），便于逐段/逐行动画。 */
  paragraph: number;
};

export type PageTextColumn = {
  index: number;
  x: number;
  y: number;
  /** 列宽 = 行高倍数 × 字号。 */
  width: number;
  height: number;
  lines: PageTextLine[];
};

export type PageTextLayout = {
  writingMode: PageTextWritingMode;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  align: PageTextAlign;
  padding: { x: number; y: number };
  /** 横排时是行；竖排时是所有字素按阅读顺序展开的行。 */
  lines: PageTextLine[];
  /** 竖排的右到左列；横排为空数组。 */
  columns: PageTextColumn[];
  contentWidth: number;
  contentHeight: number;
  /** 点文字自适应高度建议（含底框 padding）。 */
  minHeight: number;
  /** 超出字素/行数上限时丢弃了尾部内容。 */
  truncated: boolean;
};

function clampTextForLayout(text: string): { text: string; clipped: boolean } {
  const budget = MAX_PAGE_TEXT_LENGTH;
  if (text.length <= budget) return { text, clipped: false };
  let cut = budget;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return { text: text.slice(0, cut), clipped: true };
}

type WrapPiece = { text: string; width: number; paragraph: number };

function isBreakableWideToken(token: string): boolean {
  const code = token.codePointAt(0) ?? 0;
  return (
    token.length > 2 ||
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

/**
 * 字素贪心换行；与 wrapTextLines 的断行规则逐条对齐，但用前缀宽度 O(n)
 * 判断溢出，可安全处理超长段落。CJK/全角/表情允许字间折行，拉丁词优先
 * 在空格/连字符处折行，且行宽不把行尾多余的一次字距计入视觉宽。
 */
function wrapGraphemePieces(
  text: string,
  limit: number,
  naturalAdvance: (token: string) => number,
  letterSpacing: number,
  maxPieces: number,
): { pieces: WrapPiece[]; truncated: boolean } {
  const pieces: WrapPiece[] = [];
  let truncated = false;
  let paragraphIndex = -1;
  const spanWidth = (prefix: Float64Array, from: number, to: number): number => {
    const count = to - from;
    if (count <= 0) return 0;
    return Math.max(0, prefix[to] - prefix[from] + (count - 1) * letterSpacing);
  };
  for (const paragraph of text.split('\n')) {
    paragraphIndex += 1;
    if (pieces.length >= maxPieces) {
      truncated = true;
      break;
    }
    const tokens = segmentTextGraphemes(paragraph);
    if (!tokens.length) {
      pieces.push({ text: '', width: 0, paragraph: paragraphIndex });
      continue;
    }
    const prefix = new Float64Array(tokens.length + 1);
    for (let index = 0; index < tokens.length; index += 1)
      prefix[index + 1] = prefix[index] + Math.max(0, naturalAdvance(tokens[index]));
    let start = 0;
    while (start < tokens.length) {
      if (pieces.length >= maxPieces) {
        truncated = true;
        break;
      }
      let end = start;
      let lastBreak = -1;
      while (end < tokens.length) {
        const token = tokens[end];
        const candidate = spanWidth(prefix, start, end + 1);
        if (candidate > limit && end > start) {
          if (lastBreak > start && lastBreak < end) end = lastBreak;
          break;
        }
        if (token === ' ' || token === '\t' || token === '-' || isBreakableWideToken(token)) {
          lastBreak = end + 1;
        }
        end += 1;
      }
      if (end <= start) end = Math.min(tokens.length, start + 1);
      let visibleEnd = end;
      while (
        visibleEnd > start &&
        (tokens[visibleEnd - 1] === ' ' || tokens[visibleEnd - 1] === '\t')
      )
        visibleEnd -= 1;
      pieces.push({
        text: tokens.slice(start, visibleEnd).join(''),
        width: spanWidth(prefix, start, visibleEnd),
        paragraph: paragraphIndex,
      });
      start = end;
      while (start < tokens.length && tokens[start] === ' ') start += 1;
    }
  }
  if (!pieces.length) pieces.push({ text: '', width: 0, paragraph: 0 });
  return { pieces, truncated };
}

/**
 * 纯排版：输入文案、字号、增量样式与逻辑宽高，返回可画的段/行/列与
 * 最小建议内容高度。不读写工程、不依赖 Canvas，可直接单测。
 */
export function layoutPageText(input: PageTextLayoutInput): PageTextLayout {
  const fontSize = pageTextFontSize(input.fontSize);
  const style = input.style ?? null;
  const lineHeightFactor = style?.lineHeight ?? PAGE_TEXT_DEFAULT_LINE_HEIGHT;
  const lineHeight = lineHeightFactor * fontSize;
  const letterSpacing = style?.letterSpacing ?? 0;
  const padding = style?.box ? { x: style.box.paddingX, y: style.box.paddingY } : { x: 0, y: 0 };
  const writingMode: PageTextWritingMode = style?.writingMode ?? 'horizontal';
  const align: PageTextAlign = input.align ?? 'left';
  const width = Number.isFinite(input.width) ? Math.max(1, input.width) : 1;
  const height =
    input.height !== undefined && Number.isFinite(input.height) ? Math.max(1, input.height) : null;
  const innerWidth = Math.max(1, width - padding.x * 2);
  const innerHeight = height === null ? null : Math.max(1, height - padding.y * 2);
  const injected = input.measure;
  const vertical = writingMode === 'vertical';
  const naturalAdvanceOf = (value: string): number =>
    Math.max(0, injected ? injected(value) : approximateTextAdvance(value, fontSize, vertical));
  const clamped = clampTextForLayout(input.text.replace(/\r\n?/g, '\n'));
  const limit = vertical
    ? style?.frameMode === 'point'
      ? Number.POSITIVE_INFINITY
      : (innerHeight ?? Number.POSITIVE_INFINITY)
    : innerWidth;
  const { pieces, truncated } = wrapGraphemePieces(
    clamped.text,
    limit,
    naturalAdvanceOf,
    letterSpacing,
    MAX_PAGE_TEXT_LINES,
  );
  const clipped = clamped.clipped || truncated;

  if (!vertical) {
    const lines: PageTextLine[] = pieces.map((piece, index) => ({
      text: piece.text,
      width: piece.width,
      x:
        align === 'center'
          ? padding.x + (innerWidth - piece.width) / 2
          : align === 'right'
            ? padding.x + innerWidth - piece.width
            : padding.x,
      y: padding.y + index * lineHeight,
      index,
      paragraph: piece.paragraph,
    }));
    const widest = lines.reduce((max, line) => Math.max(max, line.width), 0);
    const contentHeight = lines.length * lineHeight;
    return {
      writingMode,
      fontSize,
      lineHeight,
      letterSpacing,
      align,
      padding,
      lines,
      columns: [],
      contentWidth: widest + padding.x * 2,
      contentHeight,
      minHeight: contentHeight + padding.y * 2,
      truncated: clipped,
    };
  }

  const columnAdvance = lineHeight;
  const isPointVertical = style?.frameMode === 'point';
  const maxColumns = isPointVertical
    ? pieces.length
    : Math.max(1, Math.floor(innerWidth / columnAdvance));
  const visible = pieces.slice(0, maxColumns);
  const layoutInnerWidth = isPointVertical
    ? Math.max(innerWidth, visible.length * columnAdvance)
    : Math.max(innerWidth, columnAdvance);
  const rawColumns = visible.map((piece, index) => {
    const x = Math.max(padding.x, padding.x + layoutInnerWidth - (index + 1) * columnAdvance);
    const tokens = segmentTextGraphemes(piece.text);
    let offset = 0;
    const tokenLines: PageTextLine[] = tokens.map((token, lineIndex) => {
      const advance = naturalAdvanceOf(token);
      const step = lineIndex + 1 < tokens.length ? Math.max(0, advance + letterSpacing) : advance;
      const line: PageTextLine = {
        text: token,
        width: step,
        x,
        y: padding.y + offset,
        index: lineIndex,
        paragraph: piece.paragraph,
      };
      offset += step;
      return line;
    });
    return { index, x, height: Math.max(0, offset), lines: tokenLines };
  });
  const longest = rawColumns.reduce((max, column) => Math.max(max, column.height), 0);
  // Keep empty/newline-only vertical text at least one line tall so point boxes
  // never collapse to height: 1 and become unclickable on canvas.
  const effectiveLongest = longest > 0 ? longest : lineHeight;
  const alignHeight = innerHeight ?? effectiveLongest;
  const columns: PageTextColumn[] = rawColumns.map((column) => {
    const slack = Math.max(0, alignHeight - column.height);
    const colY =
      align === 'center'
        ? padding.y + slack / 2
        : align === 'right'
          ? padding.y + slack
          : padding.y;
    const deltaY = colY - padding.y;
    return {
      index: column.index,
      x: column.x,
      y: colY,
      width: columnAdvance,
      height: column.height,
      lines:
        deltaY === 0 ? column.lines : column.lines.map((line) => ({ ...line, y: line.y + deltaY })),
    };
  });
  const flattened = columns.flatMap((column) => column.lines);
  return {
    writingMode,
    fontSize,
    lineHeight,
    letterSpacing,
    align,
    padding,
    lines: flattened,
    columns,
    contentWidth: columns.length * columnAdvance + padding.x * 2,
    contentHeight: effectiveLongest + padding.y * 2,
    minHeight: effectiveLongest + padding.y * 2,
    truncated: clipped || (!isPointVertical && pieces.length > maxColumns),
  };
}
