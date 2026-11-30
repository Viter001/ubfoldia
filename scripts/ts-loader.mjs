import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const TS_EXTENSIONS = /\.(?:[cm]?ts|tsx)$/i;
const VALID_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED_WORDS = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        !context.parentURL ||
        (!specifier.startsWith('.') && !specifier.startsWith('/')) ||
        (error && error.code !== 'ERR_MODULE_NOT_FOUND')
      ) {
        throw error;
      }
      const candidates = [
        `${specifier}.ts`,
        `${specifier}.tsx`,
        `${specifier}/index.ts`,
        `${specifier}/index.tsx`,
      ];
      if (specifier.endsWith('.js')) {
        const stem = specifier.slice(0, -3);
        candidates.unshift(`${stem}.ts`, `${stem}.tsx`);
      }
      for (const candidate of candidates) {
        const url = new URL(candidate, context.parentURL);
        if (url.protocol === 'file:' && existsSync(fileURLToPath(url))) {
          return { url: url.href, shortCircuit: true };
        }
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('file:')) {
      return nextLoad(url, context);
    }
    const parsed = new URL(url);
    const pathname = parsed.pathname;
    if (pathname.endsWith('.css')) {
      return { format: 'module', source: 'export default {};\n', shortCircuit: true };
    }
    if (pathname.endsWith('.json') && context.importAttributes?.type !== 'json') {
      const raw = readFileSync(fileURLToPath(parsed), 'utf8');
      const data = JSON.parse(raw);
      const lines = [`const data = ${JSON.stringify(data)};`, 'export default data;'];
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        for (const key of Object.keys(data)) {
          if (VALID_IDENT.test(key) && !RESERVED_WORDS.has(key)) {
            lines.push(`export const ${key} = data[${JSON.stringify(key)}];`);
          }
        }
      }
      return { format: 'module', source: `${lines.join('\n')}\n`, shortCircuit: true };
    }
    if (TS_EXTENSIONS.test(pathname) && !pathname.includes('/node_modules/')) {
      const fileName = fileURLToPath(parsed);
      const source = readFileSync(fileName, 'utf8');
      const { outputText } = ts.transpileModule(source, {
        fileName,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
          inlineSourceMap: true,
        },
      });
      return { format: 'module', source: outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
