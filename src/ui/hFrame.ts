export type HRegionKey = 'left' | 'top' | 'bottom' | 'right';
export type HVisibility = Record<HRegionKey, boolean>;
export type HBars = { left: number; right: number; middle: number };
export type BarKind = keyof HBars;
export type FrameBarKind = BarKind | 'side';
export type HFrameRect = { left: number; top: number; width: number; height: number };

export const H_REGION_ORDER: HRegionKey[] = ['left', 'top', 'bottom', 'right'];

export const H_REGIONS: Record<HRegionKey, { title: string; tone: number }> = {
  left: { title: '左区', tone: 1 },
  top: { title: '中上区', tone: 3 },
  bottom: { title: '中下区', tone: 2 },
  right: { title: '右区', tone: 4 },
};

export const DEFAULT_BARS: HBars = { left: 24, right: 76, middle: 46 };
export const DEFAULT_SIDE_SPLIT = 50;
export const MIN_REGION = 8;
export const MAX_REGION = 92;
export const MIN_MIDDLE = 10;
export const MAX_MIDDLE = 90;
export const MIN_SIDE = 12;
export const MAX_SIDE = 88;

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function withBar(bars: HBars, kind: BarKind, value: number): HBars {
  if (kind === 'left') return { ...bars, left: value };
  if (kind === 'right') return { ...bars, right: value };
  return { ...bars, middle: value };
}

/**
 * Absolute percentages for the visible regions. Every visible pixel belongs to exactly one
 * region, so hiding a region hands its space to its neighbours instead of leaving a hole.
 */
export function layoutHFrame(bars: HBars, visible: HVisibility, sideSplit: number) {
  const regions: Partial<Record<HRegionKey, HFrameRect>> = {};
  const centerVisible = visible.top || visible.bottom;
  const centerLeft = visible.left ? bars.left : 0;
  const centerRight = visible.right ? bars.right : 100;
  if (centerVisible) {
    if (visible.left) regions.left = { left: 0, top: 0, width: bars.left, height: 100 };
    if (visible.right)
      regions.right = { left: bars.right, top: 0, width: 100 - bars.right, height: 100 };
    if (visible.top && visible.bottom) {
      regions.top = {
        left: centerLeft,
        top: 0,
        width: centerRight - centerLeft,
        height: bars.middle,
      };
      regions.bottom = {
        left: centerLeft,
        top: bars.middle,
        width: centerRight - centerLeft,
        height: 100 - bars.middle,
      };
    } else if (visible.top) {
      regions.top = { left: centerLeft, top: 0, width: centerRight - centerLeft, height: 100 };
    } else if (visible.bottom) {
      regions.bottom = { left: centerLeft, top: 0, width: centerRight - centerLeft, height: 100 };
    }
  } else if (visible.left && visible.right) {
    regions.left = { left: 0, top: 0, width: sideSplit, height: 100 };
    regions.right = { left: sideSplit, top: 0, width: 100 - sideSplit, height: 100 };
  } else if (visible.left) {
    regions.left = { left: 0, top: 0, width: 100, height: 100 };
  } else if (visible.right) {
    regions.right = { left: 0, top: 0, width: 100, height: 100 };
  }
  return { regions, centerVisible, centerLeft, centerRight };
}
