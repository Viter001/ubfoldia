// One-shot MCP client for sessions that cannot register an additional server.
// All operations still go through the running editor, its approvals and command queue.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { text } from 'node:stream/consumers';

const [name = '--list', ...extra] = process.argv.slice(2);
const client = new Client({ name: 'ubfoldia-project-client', version: '1.0.0' });
try {
  if (extra.length) throw Error('只传工具名。写入参数按 UTF-8 JSON 从标准输入传入。');
  const args =
    name === '--list' || name === 'project_get'
      ? {}
      : JSON.parse((await text(process.stdin)).replace(/^\uFEFF/, ''));
  const bridge = fileURLToPath(new URL('../dist-electron/bridge.mjs', import.meta.url));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [bridge],
      env: Object.fromEntries(
        ['STUDIO_ENDPOINT', 'STUDIO_USER_DATA', 'APPDATA']
          .filter((k) => process.env[k])
          .map((k) => [k, process.env[k]]),
      ),
    }),
  );
  const { tools } = await client.listTools();
  if (name === '--list') {
    console.log(JSON.stringify(tools, null, 2));
  } else {
    if (!tools.some((tool) => tool.name === name)) throw Error('未知工具 ' + name);
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 130000 });
    if (result.isError) throw Error(result.content[0]?.text || 'MCP 调用失败');
    console.log(result.content[0].text);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
