import { _electron as electron } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export async function launchProject(run, project, timeout = 15000) {
  const profile = join(run, 'profile');
  await mkdir(profile, { recursive: true });
  const env = { ...process.env, STUDIO_USER_DATA: profile, TEMP: run, TMP: run };
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.STUDIO_EXECUTABLE;
  const executable = packaged || process.env.STUDIO_ELECTRON_RUNTIME;
  const app = await electron.launch({
    executablePath: executable ? resolve(executable) : undefined,
    args: [...(packaged ? [] : ['.']), '--project=' + project],
    env,
  });
  const close = () => app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  try {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const page = app.windows().find((window) => window.url().includes('index.html'));
      if (page) {
        page.setDefaultTimeout(timeout);
        return { app, page, close };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('Electron 主窗口加载超时');
  } catch (error) {
    await close();
    throw error;
  }
}
