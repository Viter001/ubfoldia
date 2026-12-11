# 页面编辑面板设计索引

**上位总文档**：[「页面编辑」工作区总设计（`WORKSPACE.md`）](../../workspaces/page/WORKSPACE.md)（按“工作区总文档统辖下属功能/面板文档”的新层级，后续新增与重构设计统一挂在 `docs/design/workspaces/page/` 下；本目录保留既有 4 份已落地子文档以免破坏历史链接）。总索引见[面板设计文档索引](../README.md)。

## 下辖模块（完整列表见 `WORKSPACE.md`）

| 模块 ID | 文档 | 状态 | 页面职责 |
| --- | --- | --- | --- |
| `effects` | [effects.md](effects.md) · [曲线编辑器](effects-curve-editor.md) | 已实现，阶段 3 扩展 PPT 进出场深调 | PR 风格双栏效果控件：属性树／秒表／数值滑调、片段关键帧时间线、5 预设、贝塞尔曲线与音频效果 |
| `timeline` | [timeline.md](timeline.md) | 第二版已实现，阶段 1 融合全局音轨 | 播放头、对象轨（含进出场标段）、融合全局音轨与精简本地音轨、拆出独立窗口 |
| `page-canvas` | [page-canvas.md](page-canvas.md) | 已实现，阶段 2–3 扩展标尺/网格/文字/轨道 | PR 节目监视器风格页面画布：播控、缩放平移、8 向直操、裁剪、运动轨道、标尺参考线与文本框直编 |
| `assets` | [assets.md](assets.md) | 已实现（跨区复用） | 嵌套素材箱、列表与网格、引用与安全移除、试听和跨面板拖放 |
| `tools` / `mixer` / `PageFlowNav` | [tools-and-mixer.md](../../workspaces/page/tools-and-mixer.md) | 已实现，桌面自动化验收通过 | 可自由停靠的 PR 工具面板、全局音轨融合、PR 竖向推子音轨混合器（`+15 dB`）与页内切页 |
| `layers` + 标尺/网格/排版 | [layers-and-guides.md](../../workspaces/page/layers-and-guides.md) | 已实现，桌面自动化验收通过 | 跨区复用 PS 风格合并图层面板（退役旧右栏图层标签）、标尺参考线、网格与静态对齐排版 |
| 文字与艺术字 / PPT 进出场 / 运动轨道 | [text-and-motion.md](../../workspaces/page/text-and-motion.md) | 已实现，桌面自动化验收通过 | PR 文本框直编与艺术字、PPT 进出场预设（含逐字浮现）与钢笔/形状动画运动轨道 |
| `page`（页面与转场） | [page-and-transitions.md](../../workspaces/page/page-and-transitions.md) | 已实现，桌面自动化验收通过 | 合并右栏页面背景/页尾与高阶 PPT 转场模板库（复用给流程编排）及全链路同步 |

## 页面模式的共同约束

- 共享当前工程、当前页、当前图层选择、播放头和唯一撤销栈。
- 画布直接操作、属性表单和效果控件不能各自维护第二份值。
- 效果控件与时间线是强关联模块，但可分别移动；参数输入只属于效果控件，时间线只显示和定位关键帧。
- 页面模式的面板默认布局可以模拟“左栏／中央／右栏／画布下方时间线”，但这不是模块父级。

## 设计顺序

1. `effects` 与 `timeline` 一起确认边界。
2. `page-canvas` 确认直接操作和当前时刻显示。
3. `layers`、`assets`。
4. `page-properties`、`layer-properties`、`transition`、`audio`。

PR 参考资料在对应文档初稿确认后再收集。
