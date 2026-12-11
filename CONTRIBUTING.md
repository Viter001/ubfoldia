# 参与贡献指南（Contributing to Ubfoldia）

感谢你关注 **未视之视（Ubfoldia · Interactive Narrative Studio）**！在提交 Issue 或 Pull Request 前，请先阅读以下协作约定与授权边界。

---

## 1. 许可协议与贡献者声明（重要）

本项目采用 **AGPL-3.0 + 商业授权** 双轨分发模式，详情请参阅 [LICENSE](LICENSE) 与 [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md)：

- **编辑器源码**：遵循 AGPL-3.0 开源协议，同时支持著作权人对外提供商业授权豁免。
- **作品播放器例外**：`src/player/` 及编入导出成品的自有共享播放代码另按 [MIT 许可证](src/player/LICENSE) 授权。
- **保留全部权利的资产**：`examples/` 目录下的示例工程与多媒体素材，以及「未视之视 / Ubfoldia」品牌名称与视觉标识归原作者保留，不随源码进入 AGPL-3.0。
- **贡献者许可协议（CLA）**：由于项目采用双授权模式，向本仓库提交 Pull Request 前，贡献者须确认授予著作权人在 AGPL-3.0 与商业授权双轨模式下再许可其贡献代码的权利；请仅提交你自己原创或有权合法授权的代码与资源，**不要向仓库提交未授权的第三方商业素材、字体或代码**。

---

## 2. 开发准备与代码结构

1. 环境要求与本地启动详见 [开发、测试与打包指南](docs/dev-guide.md)。
2. 架构分层、进程边界与五大不变量详见 [功能与系统架构](docs/architecture.md)。
3. 数据模型与命令约束详见 [工程数据模型与命令参考](docs/data-schema.md)。

### 提交代码时请严守以下设计原则

- **纯前端内核零耦合**：`src/core/` 必须保持零 Electron、零 Node 文件系统、零 DOM 依赖，确保编辑器、桌面预览与离线网页行为 100% 一致。
- **所有工程写操作走 `CommandService`**：禁止在 UI 组件或外部接口中绕过命令层直接篡改工程对象，确保撤销栈、校验与锁定权限贯通前后端。
- **`schemaVersion: 1` 向后兼容**：新增工程能力一律使用可选字段扩展，保证既有工程（包括 `examples/林间来信`）可零破坏打开、播放与导出。
- **编辑辅助物零污染**：标尺、参考线、网格、轨迹控制柄等编辑辅助状态不得写入作品数据、不得触发未保存脏态，也不得出现在预览或导出产物中。
- **对外文档保持独立专业术语**：面向用户与开发者的公开文档和界面文案统一使用中性的专业功能术语，不使用第三方商业软件商标简称作为功能命名。

---

## 3. 提交前自检清单

在发起 Pull Request 前，请至少完成以下本地验证（并在 Pull Request 说明中如实附带结果）：

```powershell
npm run format:check
npm run typecheck
npm run lint
npm test
npm run test:sandbox
npm run build
```

若改动涉及 Electron 主进程、IPC、面板布局、画布/时间线/音频交互或作品导出，请同步运行受影响的桌面专项验收（`npm run test:acceptance -- <专项名称>`）及基础冒烟（`npm run test:electron`）。

---

## 4. 提交规范与 Issue 反馈

- **提交说明**：建议使用清晰的中文提交信息，单次提交只包含本次任务相关文件；不要把临时调试脚本、截图或 `.agent/` 运行日志混入提交。
- **缺陷报告（Issue）**：请在 [GitHub Issues](https://github.com/Viter001/ubfoldia/issues) 附带应用版本（**设置 → 关于**）、操作系统、复现步骤、预期与实际表现；如涉及音频导出问题，请注明是通过双击 `index.html`（`file://`）还是 HTTP 方式打开。
- **功能建议**：建议先在 Issue 中讨论范围与边界，再开展大规模改动，避免与既定架构方向冲突。
