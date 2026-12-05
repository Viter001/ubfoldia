import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/**
 * FB-031: a blank split leaf accepts a module from its menu, and every migrated leaf is a
 * real tab group: its tabs drag out, another module can join it, the newest tab activates,
 * and a reload restores the same owners. Side tab groups remain valid drop targets.
 */
const dir = resolve('.agent/runs/20261124-module-dock/acceptance', 'check-' + Date.now());
const project = join(dir, 'project');
await mkdir(dir, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: join(dir, 'profile'), TEMP: dir, TMP: dir };
delete env.ELECTRON_RUN_AS_NODE;
const executable = process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME;
const app = await electron.launch({
  // A raw electron runtime needs the app directory; a packaged binary ignores the same
  // positional argument, so always pass it before the project flag.
  ...(executable ? { executablePath: executable } : {}),
  args: ['.', '--project=' + project],
  env,
});
const STORAGE_KEY = 'ubfoldia.workspace-layout.v3';
const V2_STORAGE_KEY = 'ubfoldia.workspace-layout.v2';
let page;
try {
  for (let attempt = 0; attempt < 150 && !page; attempt++) {
    page = app.windows().find((win) => win.url().includes('index.html'));
    if (!page) await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(page, 'editor window opened');
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const canvas = page.locator('.page-stage');
  const ruler = page.getByTestId('timeline-ruler');
  const left = page.getByTestId('page-h-region-left');
  const right = page.getByTestId('page-h-region-right');
  const bottom = page.getByTestId('page-h-region-bottom');

  async function shot(name) {
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (
        await BrowserWindow.getAllWindows()
          .find((window) => window.isVisible())
          .webContents.capturePage()
      )
        .toPNG()
        .toString('base64'),
    );
    await writeFile(join(dir, name + '.png'), Buffer.from(png, 'base64'));
  }

  async function saved() {
    return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
  }

  /** Hosted module ids in reading order, including every tab of a leaf group. */
  function hostedModules(tree) {
    if (!tree) return [];
    if (tree.type === 'panel') return [...(tree.panel ? [tree.panel] : []), ...(tree.tabs ?? [])];
    return tree.children.flatMap((child) => hostedModules(child.node));
  }

  async function ensurePageEditor() {
    await page.locator('.workspace-shell').waitFor();
    const frame = page.getByTestId('page-h-frame');
    if (!(await frame.isVisible().catch(() => false))) {
      const node = page.locator('.react-flow__node').first();
      if (await node.isVisible().catch(() => false)) await node.click();
      await page.getByRole('button', { name: /页面编辑/ }).click();
    }
    await frame.waitFor();
    await canvas.waitFor();
    await ruler.waitFor();
  }

  async function openBlankMenu(leaf, button = '添加分格') {
    await leaf.getByRole('button', { name: button, exact: true }).click();
    return page.getByRole('dialog', { name: button, exact: true });
  }

  async function drag(source, target) {
    const from = await source.boundingBox();
    const to = await target.boundingBox();
    assert.ok(from && to, 'drag source and target are visible');
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 8, { steps: 2 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 16 });
    await page.mouse.up();
  }

  const effectLeaf = () => left.locator('.page-region-leaf[data-page-modules*="effects"]');
  const blankLeaf = () => left.locator('.page-region-leaf.page-region-blank');

  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  await ensurePageEditor();

  // 1. Split the left content leaf so the lower half becomes a blank panel.
  await page.getByRole('button', { name: '向左侧栏添加面板', exact: true }).click();
  await page
    .getByRole('dialog', { name: '向左侧栏添加面板', exact: true })
    .getByRole('button', { name: '上下拆分', exact: true })
    .click();
  assert.equal(await left.locator('.page-region-leaf').count(), 2);
  assert.equal(await blankLeaf().count(), 1);
  assert.equal(await blankLeaf().getAttribute('data-module-drop'), 'leaf');
  await shot('01-blank-leaf');

  // 2. Real pointer drag from the center-bottom tab group into the blank leaf.
  await drag(bottom.getByRole('tab', { name: '效果控件', exact: true }), blankLeaf());
  await effectLeaf().waitFor();
  let effectTab = effectLeaf().getByRole('tab', { name: '效果控件', exact: true });
  assert.equal(await effectTab.getAttribute('aria-selected'), 'true');
  assert.equal(await bottom.getByRole('tab', { name: '效果控件', exact: true }).count(), 0);
  let stored = (await saved()).page;
  assert.deepEqual(hostedModules(stored.regionTrees?.left), ['effects']);
  assert.equal((stored.bottomPanels ?? []).includes('effects'), false);
  assert.equal(stored.rightPanels.includes('effects'), false);
  assert.equal(stored.leftPanels.includes('effects'), false);
  await shot('02-drag-from-group');

  // 3. Drag that tab back out to the right group: the leaf blanks, the group activates.
  await drag(effectTab, right.locator('.workspace-panel-group'));
  const rightEffect = right.getByRole('tab', { name: '效果控件', exact: true });
  await rightEffect.waitFor();
  assert.equal(await rightEffect.getAttribute('aria-selected'), 'true');
  await blankLeaf().waitFor();
  assert.equal(await left.locator('[data-page-module]').count(), 0);
  stored = (await saved()).page;
  assert.deepEqual(hostedModules(stored.regionTrees?.left), []);
  assert.ok(stored.rightPanels.includes('effects'));
  assert.equal(stored.rightTab, 'effects');
  await shot('03-drag-back');

  // 4. Menu migration still moves 效果控件 into the blank leaf.
  const menu = await openBlankMenu(blankLeaf());
  await menu.getByText('迁入模块', { exact: true }).waitFor();
  await menu.getByRole('button', { name: /效果控件/ }).click();
  await effectLeaf().waitFor();
  effectTab = effectLeaf().getByRole('tab', { name: '效果控件', exact: true });
  assert.equal(await effectTab.getAttribute('aria-selected'), 'true');
  assert.equal(await right.getByRole('tab', { name: '效果控件', exact: true }).count(), 0);
  assert.equal(await left.locator('[data-page-module="effects"]').count(), 1);
  stored = (await saved()).page;
  assert.deepEqual(hostedModules(stored.regionTrees?.left), ['effects']);
  assert.equal(stored.rightPanels.includes('effects'), false);
  assert.equal(stored.leftPanels.includes('effects'), false);
  await shot('04-menu-migration');

  // 5. Reload keeps the leaf group and leaves the canvas/timeline usable.
  await page.reload();
  await ensurePageEditor();
  await effectLeaf().waitFor();
  effectTab = effectLeaf().getByRole('tab', { name: '效果控件', exact: true });
  assert.equal(await effectTab.getAttribute('aria-selected'), 'true');
  assert.equal(await right.getByRole('tab', { name: '效果控件', exact: true }).count(), 0);
  await canvas.click({ position: { x: 40, y: 40 } });
  assert.equal(await ruler.isVisible(), true);
  await shot('05-reload-after-menu');

  // 6. Clicking the merged tab shows the real page and transition controls.
  const pageInspectorTitle = '页面与转场';
  const pageTab = right.getByRole('tab', { name: pageInspectorTitle, exact: true });
  await pageTab.click();
  assert.equal(await pageTab.getAttribute('aria-selected'), 'true');
  const pagePanel = right.getByRole('tabpanel', { name: pageInspectorTitle, exact: true });
  assert.equal(await pagePanel.getAttribute('aria-labelledby'), await pageTab.getAttribute('id'));
  await pagePanel.getByRole('combobox', { name: '效果', exact: true }).waitFor();
  await pagePanel.getByLabel('页面名称', { exact: true }).waitFor();
  assert.equal(await pagePanel.isVisible(), true);
  await left.getByRole('tab', { name: '图层', exact: true }).click();
  await left.locator('.library').waitFor();
  assert.equal(await left.locator('[data-page-module="effects"]').count(), 1);
  await shot('06-tab-clicks');

  // 7. A second module dropped into the occupied leaf joins its tab group and activates.
  await drag(
    bottom.getByRole('tab', { name: '音轨混合器', exact: true }),
    right.locator('.workspace-panel-group'),
  );
  await drag(pageTab, effectLeaf());
  const pageLeafTab = effectLeaf().getByRole('tab', { name: pageInspectorTitle, exact: true });
  await pageLeafTab.waitFor();
  assert.equal(await pageLeafTab.getAttribute('aria-selected'), 'true');
  assert.equal(await effectLeaf().getByRole('tab').count(), 2);
  assert.equal(await left.locator('[data-page-module="page"]').count(), 1);
  assert.equal(await left.locator('[data-page-module="effects"]').count(), 0);
  stored = (await saved()).page;
  assert.deepEqual(hostedModules(stored.regionTrees?.left), ['effects', 'page']);
  assert.equal(stored.rightPanels.includes('page'), false);
  assert.equal(stored.leftPanels.includes('page'), false);
  await shot('07-second-tab');

  // 8. Clicking the first tab activates it again without moving the tab order.
  await effectLeaf().getByRole('tab', { name: '效果控件', exact: true }).click();
  await left.locator('[data-page-module="effects"]').waitFor();
  assert.equal(await effectLeaf().getByRole('tab').count(), 2);
  assert.equal(await left.locator('[data-page-module="page"]').count(), 0);
  await shot('08-activate-first-tab');

  // 9. The merged inspector can return to the right while the leaf keeps 效果控件.
  await drag(pageLeafTab, right.locator('.workspace-panel-group'));
  await pageTab.waitFor();
  assert.equal(await pageTab.getAttribute('aria-selected'), 'true');
  assert.equal(await effectLeaf().getByRole('tab').count(), 1);
  assert.equal(
    await effectLeaf()
      .getByRole('tab', { name: '效果控件', exact: true })
      .getAttribute('aria-selected'),
    'true',
  );
  stored = (await saved()).page;
  assert.deepEqual(hostedModules(stored.regionTrees?.left), ['effects']);
  assert.ok(stored.rightPanels.includes('page'));
  assert.equal(await left.locator('[data-page-module="effects"]').count(), 1);
  await shot('09-drag-second-tab-out');

  // 10. Reload restores the group and the tab that left it.
  await page.reload();
  await ensurePageEditor();
  await effectLeaf().waitFor();
  assert.equal(await effectLeaf().getByRole('tab').count(), 1);
  assert.equal(
    await effectLeaf()
      .getByRole('tab', { name: '效果控件', exact: true })
      .getAttribute('aria-selected'),
    'true',
  );
  assert.equal(await pageTab.getAttribute('aria-selected'), 'true');
  assert.equal(await left.locator('[data-page-module="effects"]').count(), 1);
  await canvas.click({ position: { x: 60, y: 60 } });
  assert.equal(await ruler.isVisible(), true);

  // 11. Move the unified layer panel right and then drag it into the existing left group.
  const layerTab = left.getByRole('tab', { name: '图层', exact: true });
  await drag(layerTab, right.locator('.workspace-panel-group'));
  await drag(
    right.getByRole('tab', { name: '图层', exact: true }),
    left.locator('.workspace-panel-group'),
  );
  await layerTab.waitFor();
  assert.equal(await layerTab.getAttribute('aria-selected'), 'true');
  assert.equal(await right.getByRole('tab', { name: '图层', exact: true }).count(), 0);
  // Use tab navigation because the drag source suppresses immediate follow-up clicks.
  await pageTab.press('End');
  stored = (await saved()).page;
  assert.ok(stored.leftPanels.includes('layers'));
  assert.equal(stored.leftTab, 'layers');
  assert.equal(stored.rightPanels.includes('layers'), false);
  assert.equal(stored.rightTab, 'page');
  await shot('10-drag-into-contents-group');

  // 12. Reload restores both drag results and the canvas/timeline stay usable.
  await page.reload();
  await ensurePageEditor();
  await left.locator('[data-page-module="effects"]').waitFor();
  await layerTab.waitFor();
  assert.equal(await layerTab.getAttribute('aria-selected'), 'true');
  assert.equal(await right.getByRole('tab', { name: '图层', exact: true }).count(), 0);
  assert.equal(await pageTab.getAttribute('aria-selected'), 'true');
  await canvas.click({ position: { x: 60, y: 60 } });
  assert.equal(await ruler.isVisible(), true);
  await shot('11-reload-after-drags');

  // 13. Region close/restore keeps the split leaves and their modules.
  await page.getByRole('button', { name: '面板', exact: true }).click();
  const toggleLeft = page.getByTestId('page-h-toggle-left');
  await toggleLeft.click();
  assert.equal(await left.count(), 0);
  await toggleLeft.click();
  await page.keyboard.press('Escape');
  await left.locator('[data-page-module="effects"]').waitFor();
  assert.equal(await effectLeaf().getByRole('tab').count(), 1);
  assert.equal(await canvas.isVisible(), true);
  assert.equal(await ruler.isVisible(), true);

  // 14. Old v2 layouts without bottomPanels migrate legacy `animation` into center-bottom `effects`.
  await page.evaluate(
    ({ key, legacyKey }) => {
      const stored = JSON.parse(localStorage.getItem(key));
      const strip = (node) =>
        node.type === 'panel'
          ? Object.fromEntries(
              Object.entries(node).filter(
                ([field]) => !['panel', 'tabs', 'active'].includes(field),
              ),
            )
          : {
              ...node,
              children: node.children.map((child) => ({ ...child, node: strip(child.node) })),
            };
      for (const region of Object.keys(stored.page.regionTrees ?? {}))
        stored.page.regionTrees[region] = strip(stored.page.regionTrees[region]);
      delete stored.page.regionTrees?.bottom;
      stored.page.leftPanels = ['layers', 'assets'];
      stored.page.rightPanels = ['page', 'layer', 'transition', 'animation', 'audio'];
      delete stored.page.bottomPanels;
      delete stored.page.bottomTab;
      stored.page.leftTab = 'layers';
      stored.page.rightTab = 'transition';
      localStorage.setItem(legacyKey, JSON.stringify({ ...stored, version: 2 }));
      localStorage.removeItem(key);
    },
    { key: STORAGE_KEY, legacyKey: V2_STORAGE_KEY },
  );
  await page.reload();
  await ensurePageEditor();
  assert.equal(await left.locator('[data-page-module]').count(), 0);
  assert.ok((await left.locator('.page-region-leaf').count()) >= 2);
  await bottom.getByRole('tab', { name: '效果控件', exact: true }).waitFor();
  assert.equal(await pageTab.getAttribute('aria-selected'), 'true');
  assert.equal(await right.getByRole('tab', { name: '转场', exact: true }).count(), 0);
  assert.equal(await right.getByRole('tab', { name: '图层属性', exact: true }).count(), 0);
  await shot('12-old-layout');

  assert.deepEqual(errors, []);
  console.log(
    'PASS: menu migration, real 效果控件 drag in/out, second tab into an occupied leaf, activation, reload, group drag, tab clicks, region close/restore, old layout. Evidence: ' +
      dir,
  );
} catch (error) {
  if (page) {
    try {
      await shot('failure');
    } catch {}
  }
  throw error;
} finally {
  await app.close();
}
