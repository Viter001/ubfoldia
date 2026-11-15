import { H_REGION_ORDER, H_REGIONS, type HRegionKey } from './hFrame';
import {
  pageRegionOpenCount,
  pageRegionTitle,
  pageRegionVisibility,
  resetPageFrame,
  restoreAllPageRegions,
  togglePageRegion,
} from './pageFrame';
import { RibbonGroup } from './RibbonControls';
import type { WorkspaceController } from './useWorkspaceLayout';
import type { WorkspaceMode } from './workspaceLayout';

/**
 * Region controls live in the first-class 「面板」 command tab so that closing every
 * region never removes the way back. Only the H page editor uses these regions.
 */
export function PageFrameControls({
  workspace,
  mode,
}: {
  workspace: WorkspaceController;
  mode: WorkspaceMode;
}) {
  const layout = workspace.layout;
  if (mode !== 'page') {
    return (
      <small className="muted">
        流程编排沿用原有工作区；切换到页面编辑后，可在这里收起或恢复 H 分区。
      </small>
    );
  }
  const visible = pageRegionVisibility(layout);
  const openCount = pageRegionOpenCount(layout);
  const allOpen = openCount === H_REGION_ORDER.length;

  function toggle(region: HRegionKey) {
    workspace.patch(togglePageRegion(layout, mode, region));
  }

  return (
    <>
      <RibbonGroup title="区域">
        {H_REGION_ORDER.map((region) => (
          <button
            key={region}
            type="button"
            data-testid={`page-h-toggle-${region}`}
            aria-pressed={visible[region]}
            title={
              visible[region]
                ? `收起${H_REGIONS[region].title}（保留内部拆分与分隔比例）`
                : `恢复${H_REGIONS[region].title}（回到收起前的位置）`
            }
            onClick={() => toggle(region)}
          >
            {visible[region] ? '收起' : '恢复'}
            {pageRegionTitle(region)}
          </button>
        ))}
        <button
          type="button"
          data-testid="page-h-toggle-all"
          disabled={allOpen}
          title="展开全部区域，保留已有内部拆分与分隔比例"
          onClick={() => workspace.patch(restoreAllPageRegions(layout, mode))}
        >
          全部恢复
        </button>
      </RibbonGroup>
      <RibbonGroup title="布局">
        <button
          type="button"
          data-testid="page-h-reset"
          title="恢复四区与默认分隔比例；两侧宽度与面板位置保留"
          onClick={() => workspace.patch(resetPageFrame(layout, mode))}
        >
          重置分区
        </button>
        <button
          type="button"
          onClick={() => {
            workspace.patch({ middleSplit: 50 });
          }}
        >
          均分画布／时间线
        </button>
      </RibbonGroup>
      <small className="muted">
        {openCount +
          '/4 区域展开。收起只隐藏区域；关闭某区最后一个面板时该区自动收起，仍可从本标签恢复。'}
      </small>
    </>
  );
}
