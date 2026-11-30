# 页面编辑面板设计索引

**状态：框架拆分阶段。** 本目录只包含页面编辑模式的面板模块。流程编排模块见[流程面板索引](../flow/README.md)，总索引见[面板设计文档索引](../README.md)。

## 模块

| 模块 ID | 文档 | 状态 | 页面职责 |
| --- | --- | --- | --- |
| `effects` | [effects.md](effects.md) · [曲线编辑器](effects-curve-editor.md) | 第一版已初步验收；第二阶段曲线编辑器待 001 桌面复验 | PR 风格双栏效果控件：属性树／秒表／数值滑调、片段关键帧时间线、5 预设与行内速率／数值贝塞尔曲线编辑器 |
| `timeline` | [timeline.md](timeline.md) | 初稿待讨论 | 播放头、轨道、关键帧和时间范围 |
| `page-canvas` | `page-canvas.md`（计划） | 待设计 | 页面画面、选中、拖动和直接操作 |
| `layers` | `layers.md`（计划） | 待设计 | 图层顺序、显示和选择 |
| `assets` | `assets.md`（计划） | 待设计 | 导入、浏览和素材拖放 |
| `page-properties` | `page-properties.md`（计划） | 待设计 | 页面名称、背景和页面级呈现 |
| `layer-properties` | `layer-properties.md`（计划） | 待设计 | 图层基础位置、尺寸、内容和层级 |
| `transition` | `transition.md`（计划） | 待设计 | 页面转场和时长 |
| `audio` | `audio.md`（计划） | 待设计 | 背景音乐、配音、起播和试听 |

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
