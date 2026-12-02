import { z } from 'zod';
import { sharedTextStyleSchema, type SharedTextStyle } from './text-style';
export type { SharedTextStyle } from './text-style';

/**
 * 「素材处理」处理稿的数据模型（docs/design/asset-studio.md §3.3 / §7）。
 *
 * 这些类型是渲染端、主进程存储与测试之间的唯一契约：
 * - `StudioDocument` 只保存轻量元数据，绝不内联像素；
 * - 蒙版 / 补色像素单独存放在 `pixels` 映射里，键为
 *   `masks/<layerId>.png` 或 `paint/<layerId>.png`，值为 PNG data URL；
 * - 同一个字符串按图层共享，不在内存里复制整张图。
 */
export const STUDIO_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
export const MAX_STUDIO_LAYERS = 500;
export const MAX_STUDIO_CANVAS = 8192;

const id = z.string().regex(STUDIO_ID_PATTERN);
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
const coordinate = z.number().finite().min(-100000).max(100000);
const dimension = z.number().finite().min(0.1).max(20000);

export const studioBlendModeSchema = z.enum(['normal', 'multiply', 'screen', 'overlay']);
export type StudioBlendMode = z.infer<typeof studioBlendModeSchema>;

const adjustmentsSchema = z
  .object({
    brightness: z.number().finite().min(-100).max(100),
    contrast: z.number().finite().min(-100).max(100),
    saturation: z.number().finite().min(-100).max(100),
    temperature: z.number().finite().min(-100).max(100),
  })
  .strict();
export type StudioAdjustments = z.infer<typeof adjustmentsSchema>;

export const studioLayerBaseSchema = z
  .object({
    id,
    name: z.string().min(1).max(300),
    visible: z.boolean(),
    locked: z.boolean(),
    /** 画布坐标下的包围盒左上角与尺寸。 */
    x: coordinate,
    y: coordinate,
    width: dimension,
    height: dimension,
    /** 角度（度），围绕包围盒中心旋转。 */
    rotation: z.number().finite().min(-3600).max(3600),
    flipX: z.boolean(),
    flipY: z.boolean(),
    /** 0 .. 1 */
    opacity: z.number().finite().min(0).max(1),
    blendMode: studioBlendModeSchema,
    adjustments: adjustmentsSchema,
  })
  .strict();

const cropSchema = z
  .object({
    /** 归一化源图坐标（0..1），左 < 右、上 < 下。 */
    left: z.number().finite().min(0).max(1),
    top: z.number().finite().min(0).max(1),
    right: z.number().finite().min(0).max(1),
    bottom: z.number().finite().min(0).max(1),
  })
  .strict()
  .refine((value) => value.right > value.left + 1e-6 && value.bottom > value.top + 1e-6, {
    message: 'INVALID_STUDIO_CROP',
  });
export type StudioCrop = z.infer<typeof cropSchema>;

export const studioImageLayerSchema = studioLayerBaseSchema
  .extend({
    type: z.literal('image'),
    /** 指向工程素材库中的源图片 ID。 */
    assetId: id,
    /** 源图坐标系下的非破坏性矩形裁剪；null 表示不裁剪。 */
    crop: cropSchema.nullable(),
    /** 是否存在 masks/<layerId>.png。 */
    hasMask: z.boolean(),
  })
  .strict();

export const studioPaintLayerSchema = studioLayerBaseSchema
  .extend({
    type: z.literal('paint'),
    /** 是否存在 paint/<layerId>.png。 */
    hasPixels: z.boolean(),
  })
  .strict();

export const studioShapeLayerSchema = studioLayerBaseSchema
  .extend({
    type: z.literal('shape'),
    shape: z.enum(['rect', 'rounded-rect', 'ellipse', 'line', 'arrow']),
    fill: hex.nullable(),
    stroke: hex.nullable(),
    strokeWidth: z.number().finite().min(0).max(64),
    cornerRadius: z.number().finite().min(0).max(1024),
  })
  .strict();

export const studioTextLayerSchema = studioLayerBaseSchema
  .extend({
    type: z.literal('text'),
    style: sharedTextStyleSchema,
  })
  .strict();

export const studioLayerSchema = z.discriminatedUnion('type', [
  studioImageLayerSchema,
  studioPaintLayerSchema,
  studioShapeLayerSchema,
  studioTextLayerSchema,
]);

export type StudioImageLayer = z.infer<typeof studioImageLayerSchema>;
export type StudioPaintLayer = z.infer<typeof studioPaintLayerSchema>;
export type StudioShapeLayer = z.infer<typeof studioShapeLayerSchema>;
export type StudioTextLayer = z.infer<typeof studioTextLayerSchema>;
export type StudioLayer = StudioImageLayer | StudioPaintLayer | StudioShapeLayer | StudioTextLayer;

export const studioDocumentSchema = z
  .object({
    version: z.literal(1),
    id,
    name: z.string().min(1).max(300),
    width: z.number().int().min(1).max(MAX_STUDIO_CANVAS),
    height: z.number().int().min(1).max(MAX_STUDIO_CANVAS),
    /** 'transparent' 表示透明棋盘底，或纯色 hex。 */
    background: z.union([z.literal('transparent'), hex]),
    /** 已链接的成品素材；更新成品时默认覆盖该素材。 */
    linkedAssetId: id.nullable(),
    /** 导出时默认归属的素材箱 ID。 */
    defaultTargetBinId: id.nullable(),
    /** 从底到顶顺序，数组末尾在最上层。 */
    layers: z.array(studioLayerSchema).max(MAX_STUDIO_LAYERS),
    updatedAt: z
      .string()
      .min(1)
      .max(64)
      .refine((value) => !Number.isNaN(Date.parse(value)), { message: 'INVALID_STUDIO_TIME' }),
  })
  .strict();

export type StudioDocument = z.infer<typeof studioDocumentSchema>;

/**
 * 打开/保存时在主进程与渲染端之间传递的完整草稿。
 * `pixels` 的键必须与图层 id 对应；不属于任何图层的键会被拒绝。
 */
export type StudioDraft = {
  doc: StudioDocument;
  pixels: Record<string, string>;
};

export const STUDIO_TOOLS = [
  'select',
  'rect-select',
  'lasso',
  'wand',
  'mask-erase',
  'mask-restore',
  'paint',
  'eraser',
  'eyedropper',
  'shape',
  'text',
  'crop',
] as const;
export type StudioTool = (typeof STUDIO_TOOLS)[number];

export const STUDIO_PIXEL_KEY = /^(masks|paint)\/([a-zA-Z0-9_-]{1,128})\.png$/;

export type StudioPixelKind = 'mask' | 'paint';

export function defaultAdjustments(): StudioAdjustments {
  return { brightness: 0, contrast: 0, saturation: 0, temperature: 0 };
}

/** 像素文件在草稿目录内的相对键（始终使用正斜杠）。 */
export function studioPixelKey(layerId: string, kind: StudioPixelKind): string {
  return (kind === 'mask' ? 'masks/' : 'paint/') + layerId + '.png';
}

export function studioLayerPixelKey(layer: StudioLayer): string | null {
  if (layer.type === 'image') return studioPixelKey(layer.id, 'mask');
  if (layer.type === 'paint') return studioPixelKey(layer.id, 'paint');
  return null;
}

/** 像素键是否属于该图层（类型必须匹配）。 */
export function studioPixelKeyMatchesLayer(key: string, layer: StudioLayer): boolean {
  const match = STUDIO_PIXEL_KEY.exec(key);
  if (!match) return false;
  if (layer.type !== 'image' && layer.type !== 'paint') return false;
  return match[2] === layer.id && (match[1] === 'masks') === (layer.type === 'image');
}

/**
 * 解析并校验处理稿。除 schema 外还检查：
 * - 图层 id 唯一；
 * - 文本层 id 唯一（与图层 id 同一空间）；
 * - 画布宽高为整数且不超过 8192。
 * 错误信息保留稳定的错误码前缀，便于 UI 与测试识别。
 */
export function parseStudioDocument(input: unknown): StudioDocument {
  const parsed = studioDocumentSchema.parse(input);
  const ids = new Set<string>();
  for (const layer of parsed.layers) {
    if (ids.has(layer.id)) throw Error('DUPLICATE_STUDIO_LAYER');
    ids.add(layer.id);
  }
  return parsed;
}

export type NewStudioDocumentInput = {
  id: string;
  name: string;
  width: number;
  height: number;
  background?: 'transparent' | string;
  layers?: StudioLayer[];
  linkedAssetId?: string | null;
  defaultTargetBinId?: string | null;
  updatedAt?: string;
};

/** 构造一份可保存的空白处理稿。 */
export function createStudioDocument(input: NewStudioDocumentInput): StudioDocument {
  return parseStudioDocument({
    version: 1,
    id: input.id,
    name: input.name,
    width: Math.round(input.width),
    height: Math.round(input.height),
    background: input.background ?? 'transparent',
    linkedAssetId: input.linkedAssetId ?? null,
    defaultTargetBinId: input.defaultTargetBinId ?? null,
    layers: input.layers ?? [],
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  });
}

/** 只读遍历图片层引用的素材 ID；清理未引用素材时保护这些原图。 */
export function referencedAssetIdsInStudioDoc(doc: StudioDocument): Set<string> {
  const ids = new Set<string>();
  for (const layer of doc.layers) if (layer.type === 'image') ids.add(layer.assetId);
  return ids;
}

export function referencedAssetIdsInStudioDocs(docs: Iterable<StudioDocument>): Set<string> {
  const ids = new Set<string>();
  for (const doc of docs) for (const id of referencedAssetIdsInStudioDoc(doc)) ids.add(id);
  return ids;
}

/** 更新 updatedAt 并返回浅拷贝，不动原文档。 */
export function touchStudioDocument(doc: StudioDocument, now = new Date()): StudioDocument {
  return { ...doc, updatedAt: now.toISOString() };
}

export function findStudioLayer(doc: StudioDocument, layerId: string): StudioLayer | undefined {
  return doc.layers.find((layer) => layer.id === layerId);
}

/** 替换一个图层；找不到时返回原文档（不变）。 */
export function replaceStudioLayer(
  doc: StudioDocument,
  layer: StudioLayer,
  now = new Date(),
): StudioDocument {
  if (!doc.layers.some((item) => item.id === layer.id)) return doc;
  return touchStudioDocument(
    { ...doc, layers: doc.layers.map((item) => (item.id === layer.id ? layer : item)) },
    now,
  );
}

/** 在指定层序插入图层；默认追加到最上层。 */
export function addStudioLayer(
  doc: StudioDocument,
  layer: StudioLayer,
  index = doc.layers.length,
  now = new Date(),
): StudioDocument {
  if (doc.layers.some((item) => item.id === layer.id)) throw Error('DUPLICATE_STUDIO_LAYER');
  if (doc.layers.length >= MAX_STUDIO_LAYERS) throw Error('STUDIO_LAYER_LIMIT');
  const at = Math.max(0, Math.min(doc.layers.length, Math.round(index)));
  const layers = [...doc.layers];
  layers.splice(at, 0, layer);
  return touchStudioDocument({ ...doc, layers }, now);
}

/** 删除图层；返回新文档与被删除图层（便于调用方清理像素）。 */
export function removeStudioLayer(
  doc: StudioDocument,
  layerId: string,
  now = new Date(),
): { doc: StudioDocument; removed: StudioLayer | null } {
  const removed = doc.layers.find((layer) => layer.id === layerId) ?? null;
  if (!removed) return { doc, removed: null };
  return {
    doc: touchStudioDocument(
      { ...doc, layers: doc.layers.filter((layer) => layer.id !== layerId) },
      now,
    ),
    removed,
  };
}

/** 调整图层在数组中的位置（0 = 最底层）。 */
export function moveStudioLayer(
  doc: StudioDocument,
  layerId: string,
  toIndex: number,
  now = new Date(),
): StudioDocument {
  const from = doc.layers.findIndex((layer) => layer.id === layerId);
  if (from < 0) return doc;
  const layers = [...doc.layers];
  const [layer] = layers.splice(from, 1);
  const to = Math.max(0, Math.min(layers.length, Math.round(toIndex)));
  layers.splice(to, 0, layer);
  if (layers.every((item, index) => item === doc.layers[index])) return doc;
  return touchStudioDocument({ ...doc, layers }, now);
}
