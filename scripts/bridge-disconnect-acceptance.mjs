import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const directory = await mkdtemp(join(tmpdir(), 'ubfoldia-bridge-'));
const pipe =
  process.platform === 'win32'
    ? '\\\\.\\pipe\\ubfoldia-' + randomUUID()
    : join(directory, 'desktop.sock');
const endpoint = join(directory, 'endpoint.json');
await writeFile(endpoint, JSON.stringify({ pipe, token: 'test' }));
const replies = ['', '{"partial":', 'bad json\n', '{"result":"ok"}\n'];
const desktop = createServer((socket) => socket.once('data', () => socket.end(replies.shift())));
desktop.listen(pipe);
await once(desktop, 'listening');
const client = new Client({ name: 'bridge-regression', version: '1' });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('dist-electron/bridge.mjs')],
      env: { STUDIO_ENDPOINT: endpoint },
    }),
  );
  for (const error of [/未收到完整响应/, /未收到完整响应/, /SyntaxError/]) {
    const response = await client.callTool({ name: 'project_get', arguments: {} }, undefined, {
      timeout: 3000,
    });
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, error);
  }
  const success = await client.callTool({ name: 'project_get', arguments: {} });
  assert.equal(JSON.parse(success.content[0].text), 'ok');
  console.log('PASS bridge: empty close, partial close, malformed frame, complete response');
} finally {
  await client.close();
  desktop.close();
}
