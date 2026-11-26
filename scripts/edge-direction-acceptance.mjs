import { launchProject } from './lib/electron-harness.mjs';
import { resolve, join } from 'node:path';
import { mkdir, cp, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const run = resolve('.agent/runs/ui-edge-directions/check-' + Date.now());
const project = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const { page, close } = await launchProject(run, project, 12000);
try {
  await page.getByText('流程工作区', { exact: true }).waitFor();
  await page.getByLabel('连线方向图例').waitFor();
  await page.locator('.flow-column').first().waitFor();
  assert.equal(await page.locator('.flow-column-label').first().innerText(), '第 1 层');
  assert.equal(await page.locator('.page-card .page-level').first().innerText(), '第 1 层');
  const invoke = (action, payload) =>
    page.evaluate(
      async ({ action, payload }) => {
        const result = await window.studio.invoke(action, payload);
        if (!result.ok) throw Error(result.error);
        return result.value;
      },
      { action, payload },
    );
  const colors = () =>
    page
      .locator('.react-flow__edge-path')
      .evaluateAll((paths) => paths.map((path) => getComputedStyle(path).stroke));
  let actual = await colors();
  assert.ok(actual.includes('rgb(78, 201, 122)'), `forward green missing: ${actual}`);
  assert.ok(actual.includes('rgb(223, 255, 0)'), `loop yellow missing: ${actual}`);
  assert.ok(actual.includes('rgb(217, 154, 255)'), `loop-back purple missing: ${actual}`);
  assert.deepEqual(
    await page
      .locator('.flow-legend > span')
      .evaluateAll((nodes) => nodes.map((n) => n.textContent)),
    ['前进', '循环', '后退', '循环后退'],
  );
  assert.equal(await page.locator('.flow-legend-note').innerText(), '循环 = 环内前进');

  const state = await invoke('state');
  const source = state.project.pages[1];
  const added = await invoke('command', { type: 'page.add', name: '回看线索' });
  const backTarget = added.project.pages.at(-1);
  await invoke('command', {
    type: 'page.patch',
    pageId: backTarget.id,
    patch: { position: { x: 60, y: 520 } },
  });
  await invoke('command', {
    type: 'exit.add',
    pageId: source.id,
    label: '回头查看',
    target: backTarget.id,
  });
  await page.getByText('回头查看', { exact: true }).waitFor();
  actual = await colors();
  assert.ok(actual.includes('rgb(120, 150, 255)'), `back blue missing: ${actual}`);
  assert.ok(actual.includes('rgb(223, 255, 0)'), `loop yellow missing after add: ${actual}`);
  assert.ok(actual.includes('rgb(217, 154, 255)'), `loop-back purple missing after add: ${actual}`);
  assert.ok(actual.includes('rgb(78, 201, 122)'), `forward green missing after add: ${actual}`);
  await page.screenshot({ path: join(run, 'flow-directions.png') });
  await writeFile(
    join(run, 'result.json'),
    JSON.stringify(
      {
        passed: true,
        colors: actual,
        legend: ['前进', '循环', '后退', '循环后退'],
        cycleNote: '循环 = 环内前进',
      },
      null,
      2,
    ),
  );
  console.log('PASS edge direction colors', run);
} finally {
  await close();
}
