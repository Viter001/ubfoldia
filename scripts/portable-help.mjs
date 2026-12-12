import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const GUIDE_FILES = Object.freeze([
  'quickstart.md',
  'workspaces.md',
  'shortcuts-and-layout.md',
  'export-and-faq.md',
]);
export const HELP_DOC = '使用说明.md';
export const STATUS_DOC = '产品版本状态.md';
export const AGENT_DOC = 'Agent接入说明.md';
export const LICENSE_DOC = 'LICENSE-COMMERCIAL.md';

const STATUS_SOURCE = 'docs/product-status.md';
const AGENT_SOURCE = 'docs/agent-tools.md';
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
const BRIDGE = '<解压目录>/resources/app/dist-electron/bridge.mjs';

/**
 * Keep only links that stay inside the portable package; unknown relative targets
 * degrade to plain text so later doc edits cannot leak broken links into the archive.
 */
function portableMarkdown(text, resolveTarget) {
  return text.replace(LINK, (match, label, target) => {
    if (EXTERNAL.test(target)) return match;
    const mapped = resolveTarget(target);
    return mapped ? `[${label}](${mapped})` : label;
  });
}

function guideName(target) {
  const match = /^(?:\.\/)?(?:(?:docs\/)?guide\/)([\w.-]+\.md)$/.exec(target);
  return match && GUIDE_FILES.includes(match[1]) ? match[1] : null;
}

function resolveStatusTarget(target) {
  const guide = guideName(target);
  if (guide) return `docs/guide/${guide}`;
  if (target === 'agent-tools.md' || target === AGENT_DOC) return AGENT_DOC;
  return null;
}

/** The status page keeps prose but only links to manuals that ship in the package. */
function portableStatus(source) {
  return portableMarkdown(source, resolveStatusTarget);
}

/** The agent page must not present source-only scripts as runnable inside the package. */
function portableAgentDoc(source) {
  let text = portableMarkdown(source, (target) => (target === AGENT_DOC ? AGENT_DOC : null));
  text = text
    .replace(/"[^"\n]*dist-electron[\\/]bridge\.mjs"/g, `"${BRIDGE}"`)
    .replace(/'[^'\n]*dist-electron[\\/]bridge\.mjs'/g, `'${BRIDGE}'`)
    .replace(
      '源码构建后 bridge 在 `dist-electron/bridge.mjs`；打包版在 `resources/app/dist-electron/bridge.mjs`。',
      '打包版 bridge 在 `' + BRIDGE + '`；源码版在源码仓库的 `dist-electron/bridge.mjs`。',
    )
    .replace(
      '这是本机已核对的 Node 与打包 bridge 路径；其他机器应替换路径。',
      '`<解压目录>` 指本便携包的解压位置；Node 路径请按本机实际安装替换。',
    )
    .replace(
      '可执行验证见 `scripts/agent-host.mjs`，仅针对脚本创建的一次性工程。',
      '可执行验证见源码仓库中的 `scripts/agent-host.mjs`（便携包未附脚本），仅针对脚本创建的一次性工程。',
    )
    .replace(
      /```powershell\r?\nnode scripts\/agent-call\.mjs --list/,
      '以下命令仅在源码仓库中运行，便携包未附带 `scripts/`。\n\n```powershell\nnode scripts/agent-call.mjs --list',
    )
    .replace(/讨论来源见 D-024[^。]*。/, '');
  return text;
}

// Electron owns LICENSE at the package root. Keep the editor license alongside it.
function portableLicense(source) {
  return portableMarkdown(source, (target) => {
    if (target === 'LICENSE') return 'LICENSE-AGPL.txt';
    return target === 'src/player/LICENSE' ? target : null;
  });
}

/** Short offline entry page; the development README is intentionally not reused. */
function portableHelpDoc() {
  return [
    '# 使用说明',
    '',
    '《未视之视 · Ubfoldia》Windows 便携版离线说明。软件不需要联网，作品工程保存在本地目录。',
    '',
    '## 入口文档',
    '',
    '- [产品版本状态](产品版本状态.md)：本版已具备的能力与明确边界',
    '- [10 分钟快速上手](docs/guide/quickstart.md)：解压、体验示例工程、新建作品到导出',
    '- [四大工作区操作手册](docs/guide/workspaces.md)',
    '- [快捷键速查与工作区定制](docs/guide/shortcuts-and-layout.md)',
    '- [作品导出、部署与常见问题](docs/guide/export-and-faq.md)',
    '- [外部 Agent（MCP）接入说明](Agent接入说明.md)：可选，供外部 AI 宿主调用',
    '- [构建信息.json](构建信息.json)：版本、构建时间与源码提交，反馈问题时请附上',
    '',
    '## 运行',
    '',
    '- 请先把整个目录解压到普通应用目录，再运行 `Ubfoldia.exe`；不要在压缩包内或受低完整性隔离的开发工作区直接运行。',
    '- 双击 `打开示例.cmd` 可载入示例工程；也可点击「打开」选择 `示例工程/林间来信/project.json`。',
    '',
    '## 建议的第一次验证',
    '',
    '1. 把 `示例工程/林间来信` 整个目录复制到包外（例如 `文档/林间来信-副本`），避免更新软件时丢失修改。',
    '2. 在软件中点击「打开」，选择副本里的 `project.json`，确认页面、图层与时间线正常显示。',
    '3. 作一处小改动并保存，关闭后重新打开副本，确认改动仍在。',
    '4. 通过「文件 → 导出作品…」把副本导出到另一个空目录，双击导出的 `index.html` 检查离线阅读。',
    '',
    '## 使用软件与交付给读者的区别',
    '',
    '- **使用软件**：用 `Ubfoldia.exe` 制作、预览与导出作品；工程目录里的 `project.json`、`assets/`、`studio/` 需要完整保留，复制整个工程目录即可迁移。',
    '- **交付给读者**：导出结果是独立的离线网页目录或 ZIP，读者解压后双击 `index.html` 用浏览器阅读，不需要安装 Ubfoldia，也不需要联网。',
    '- 导出前建议先在桌面预览中走完主要分支；用 `file://` 直接打开时音频增益上限为 0 dB，需要完整音频能力请用桌面预览或静态 HTTP 部署。',
    '- 导出目录中的 `LICENSES.txt` 随附播放器许可；你的原创故事与素材归你所有。',
    '',
    '## 许可',
    '',
    '编辑器源码采用 AGPL-3.0 与商业授权双轨，商业使用范围见 [商业授权与范围说明](LICENSE-COMMERCIAL.md)。',
    '',
  ].join('\n');
}

/**
 * Write the portable help set into an already packaged directory.
 * Never writes `LICENSE`: that name belongs to the bundled Electron runtime.
 */
export async function writePortableHelp(root, destination) {
  await mkdir(destination, { recursive: true });
  const written = [];
  const guideTarget = join(destination, 'docs/guide');
  await mkdir(guideTarget, { recursive: true });
  for (const name of GUIDE_FILES) {
    await cp(join(root, 'docs/guide', name), join(guideTarget, name));
    written.push(`docs/guide/${name}`);
  }
  const status = await readFile(join(root, STATUS_SOURCE), 'utf8');
  await writeFile(join(destination, STATUS_DOC), portableStatus(status));
  written.push(STATUS_DOC);
  const agent = await readFile(join(root, AGENT_SOURCE), 'utf8');
  await writeFile(join(destination, AGENT_DOC), portableAgentDoc(agent));
  written.push(AGENT_DOC);
  await writeFile(join(destination, HELP_DOC), portableHelpDoc());
  written.push(HELP_DOC);
  const license = await readFile(join(root, LICENSE_DOC), 'utf8');
  await writeFile(join(destination, LICENSE_DOC), portableLicense(license));
  written.push(LICENSE_DOC);
  await cp(join(root, 'LICENSE'), join(destination, 'LICENSE-AGPL.txt'));
  written.push('LICENSE-AGPL.txt');
  await mkdir(join(destination, 'src/player'), { recursive: true });
  await cp(join(root, 'src/player/LICENSE'), join(destination, 'src/player/LICENSE'));
  written.push('src/player/LICENSE');
  return written;
}
