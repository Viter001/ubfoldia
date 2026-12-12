import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const portableHelp = (await import(
  new URL('../scripts/portable-help.mjs', import.meta.url).href
)) as {
  GUIDE_FILES: string[];
  HELP_DOC: string;
  STATUS_DOC: string;
  AGENT_DOC: string;
  LICENSE_DOC: string;
  writePortableHelp: (root: string, destination: string) => Promise<string[]>;
};
const { GUIDE_FILES, HELP_DOC, STATUS_DOC, AGENT_DOC, LICENSE_DOC, writePortableHelp } =
  portableHelp;

const tempBase = process.env.TEMP ?? process.env.TMP ?? repoRoot;
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

async function makeFixture() {
  const base = await mkdtemp(join(tempBase, 'portable-help-'));
  const sourceRoot = join(base, 'source');
  await mkdir(join(sourceRoot, 'docs/guide'), { recursive: true });
  for (const name of GUIDE_FILES)
    await cp(join(repoRoot, 'docs/guide', name), join(sourceRoot, 'docs/guide', name));
  for (const name of ['product-status.md', 'agent-tools.md'])
    await cp(join(repoRoot, 'docs', name), join(sourceRoot, 'docs', name));
  await cp(join(repoRoot, LICENSE_DOC), join(sourceRoot, LICENSE_DOC));
  await cp(join(repoRoot, 'LICENSE'), join(sourceRoot, 'LICENSE'));
  await mkdir(join(sourceRoot, 'src/player'), { recursive: true });
  await cp(join(repoRoot, 'src/player/LICENSE'), join(sourceRoot, 'src/player/LICENSE'));
  await mkdir(join(sourceRoot, 'dist-electron'), { recursive: true });
  await writeFile(join(sourceRoot, 'dist-electron/build-info.json'), '{"version":"0.0.0"}\n');
  return { base, sourceRoot, destination: join(base, 'app') };
}

/** Emulates the packager output that already carries 构建信息.json and Electron's LICENSE. */
async function seedPackage(destination: string) {
  await mkdir(destination, { recursive: true });
  await writeFile(join(destination, 'LICENSE'), 'Electron runtime license\n');
  await writeFile(join(destination, '构建信息.json'), '{"version":"0.0.0"}\n');
}

async function markdownFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await markdownFiles(path)));
    else if (entry.name.endsWith('.md')) files.push(path);
  }
  return files;
}

function relativeLinks(text: string) {
  return [...text.matchAll(LINK)]
    .map((match) => match[2])
    .filter((target) => !EXTERNAL.test(target));
}

test('portable help keeps every relative link reachable inside the package', async () => {
  const { base, sourceRoot, destination } = await makeFixture();
  try {
    await seedPackage(destination);
    const written = await writePortableHelp(sourceRoot, destination);

    for (const name of GUIDE_FILES) {
      assert.ok(existsSync(join(destination, 'docs/guide', name)), name);
    }
    const guideEntries = (await readdir(join(destination, 'docs/guide'))).sort();
    assert.deepEqual(guideEntries, [...GUIDE_FILES].sort());
    assert.deepEqual(
      written.sort(),
      [
        ...GUIDE_FILES.map((name) => `docs/guide/${name}`),
        STATUS_DOC,
        AGENT_DOC,
        HELP_DOC,
        LICENSE_DOC,
        'LICENSE-AGPL.txt',
        'src/player/LICENSE',
      ].sort(),
    );
    assert.ok(!written.includes('LICENSE'), 'must not overwrite the Electron LICENSE');

    const status = await readFile(join(destination, STATUS_DOC), 'utf8');
    assert.ok(status.includes('](docs/guide/quickstart.md)'));
    assert.ok(status.includes('](Agent接入说明.md)'));
    assert.ok(status.includes('功能与系统架构'), 'unknown doc keeps its label as text');
    for (const broken of [
      '](guide/',
      '](agent-tools.md)',
      '](architecture.md)',
      '](product-plan-mvp.md)',
      '](product-roadmap.md)',
    ])
      assert.ok(!status.includes(broken), broken);

    const agent = await readFile(join(destination, AGENT_DOC), 'utf8');
    assert.ok(agent.includes('resources/app/dist-electron/bridge.mjs'));
    assert.ok(!agent.includes('E:/code saving'), 'no development absolute paths');
    assert.ok(agent.includes('源码仓库中的 `scripts/agent-host.mjs`'));
    assert.ok(agent.includes('以下命令仅在源码仓库中运行'));
    assert.ok(!agent.includes('D-024'), 'no reference to local-only records');

    const help = await readFile(join(destination, HELP_DOC), 'utf8');
    for (const target of [
      STATUS_DOC,
      AGENT_DOC,
      '构建信息.json',
      ...GUIDE_FILES.map((name) => `docs/guide/${name}`),
    ])
      assert.ok(help.includes(`](${target})`), target);
    assert.ok(help.includes('复制到包外'));
    assert.ok(help.includes('另一个空目录'));
    assert.ok(help.includes('index.html'));
    assert.ok(help.includes('读者'));

    assert.equal(
      await readFile(join(destination, 'LICENSE'), 'utf8'),
      'Electron runtime license\n',
    );

    for (const file of await markdownFiles(destination)) {
      const text = await readFile(file, 'utf8');
      for (const target of relativeLinks(text)) {
        const resolved = resolve(dirname(file), decodeURI(target));
        assert.ok(existsSync(resolved), `${relative(destination, file)} -> ${target}`);
      }
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('portable help strips unknown relative links but keeps text and external links', async () => {
  const { base, sourceRoot, destination } = await makeFixture();
  try {
    await seedPackage(destination);
    await writeFile(
      join(sourceRoot, 'docs/product-status.md'),
      [
        '# 状态',
        '',
        '- [系统架构](architecture.md)',
        '- [工作区手册](guide/workspaces.md)',
        '- [尚未分发](docs/dev-guide.md)',
        '- [官方文档](https://example.com/docs)',
        '- [回到顶部](#top)',
        '',
      ].join('\n'),
    );
    await writePortableHelp(sourceRoot, destination);
    const status = await readFile(join(destination, STATUS_DOC), 'utf8');
    assert.ok(status.includes('系统架构'), 'label survives after link removal');
    assert.ok(!status.includes('architecture.md'));
    assert.ok(!status.includes('dev-guide.md'));
    assert.ok(status.includes('](docs/guide/workspaces.md)'));
    assert.ok(status.includes('](https://example.com/docs)'));
    assert.ok(status.includes('](#top)'));
    for (const target of relativeLinks(status)) {
      assert.ok(existsSync(resolve(dirname(join(destination, STATUS_DOC)), target)), target);
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
