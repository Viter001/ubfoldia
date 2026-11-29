import type { HRegionKey } from './hFrame';

/** Where a dragged module tab can be dropped during one page-editor drag. */
export type ModuleDropTarget =
  | { kind: 'leaf'; region: HRegionKey; leafId: string }
  | { kind: 'group'; side: 'left' | 'right' | 'bottom' };

const REGIONS: HRegionKey[] = ['left', 'top', 'bottom', 'right'];

/** Read the drop contract from the nearest marked element under the pointer. */
export function readModuleDropTarget(element: Element | null): ModuleDropTarget | null {
  const host = element?.closest<HTMLElement>('[data-module-drop]');
  if (!host) return null;
  if (host.dataset.moduleDrop === 'leaf') {
    const region = host.dataset.dropRegion as HRegionKey | undefined;
    const leafId = host.dataset.dropLeaf;
    if (leafId && region && REGIONS.includes(region)) return { kind: 'leaf', region, leafId };
    return null;
  }
  if (host.dataset.moduleDrop === 'group') {
    const side = host.dataset.moduleSide;
    if (side === 'left' || side === 'right' || side === 'bottom') return { kind: 'group', side };
  }
  return null;
}
