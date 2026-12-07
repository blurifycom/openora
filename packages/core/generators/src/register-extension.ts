import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const listStartRe = /export const extensions = (?:defineExtensions\()?\[/;
const identifierRe = /^[A-Za-z_$][\w$]*$/;
const fileUrlImportRe = /import\s*\{[^}]*\bfileURLToPath\b[^}]*\}\s*from\s*['"]node:url['"]/;

export const EXTENSIONS_CONFIG_LOCATIONS = [
  'extensions.config.ts',
  join('apps', 'api', 'src', 'extensions.config.ts'),
] as const;

export const placementKey = (id: string): string => (identifierRe.test(id) ? id : `'${id}'`);

type CodeChar = { readonly index: number; readonly quoted: boolean };

function* codeChars(src: string, from: number): Generator<CodeChar> {
  let i = from;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      const eol = src.indexOf('\n', i);
      if (eol === -1) {
        return;
      }
      i = eol;
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) {
        return;
      }
      i = end + 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      yield { index: i, quoted: true };
      i++;
      while (i < src.length && src[i] !== ch) {
        if (src[i] === '\\' && i + 1 < src.length) {
          yield { index: i, quoted: true };
          i++;
        }
        yield { index: i, quoted: true };
        i++;
      }
      if (i < src.length) {
        yield { index: i, quoted: true };
        i++;
      }
    } else {
      yield { index: i, quoted: false };
      i++;
    }
  }
}

function closingBracket(src: string, open: number): number {
  let depth = 0;
  for (const { index, quoted } of codeChars(src, open)) {
    if (quoted) {
      continue;
    }
    if (src[index] === '[') {
      depth++;
    } else if (src[index] === ']') {
      depth--;
      if (depth === 0) {
        return index;
      }
    }
  }
  throw new Error('extensions.config.ts has no closing ] for its extensions list');
}

function listBounds(src: string): { open: number; close: number } {
  const start = listStartRe.exec(src);
  if (start === null) {
    throw new Error('extensions.config.ts has no `export const extensions = [...]` list');
  }
  const open = start.index + start[0].length - 1;
  return { open, close: closingBracket(src, open) };
}

export function assertExtensionList(src: string): void {
  listBounds(src);
}

function codeIndices(src: string, from: number, to: number): number[] {
  const indices: number[] = [];
  for (const { index, quoted } of codeChars(src.slice(0, to), from)) {
    if (quoted || !/\s/.test(src[index] ?? '')) {
      indices.push(index);
    }
  }
  return indices;
}

const usesFileUrlPaths = (src: string): boolean =>
  src.includes('fileURLToPath(') || !/\bpath:\s*['"`]/.test(src);

const pathExpression = (src: string, importPath: string): string =>
  usesFileUrlPaths(src)
    ? `fileURLToPath(new URL('${importPath}', import.meta.url))`
    : `'${importPath}'`;

const withFileUrlImport = (src: string): string =>
  fileUrlImportRe.test(src) ? src : `import { fileURLToPath } from 'node:url';\n${src}`;

export function appendExtension(src: string, id: string, importPath: string): string {
  const { open, close } = listBounds(src);
  const line = `  { id: '${id}', path: ${pathExpression(src, importPath)} },`;
  const code = codeIndices(src, open + 1, close);
  const first = code[0];
  const last = code.at(-1);
  let list: string;
  if (first === undefined || last === undefined) {
    list = `${src.slice(open + 1, close).replace(/\s*$/, '')}\n${line}\n`;
  } else {
    const head = src.slice(open + 1, last + 1);
    const tail = src.slice(last + 1, close).replace(/\s*$/, '');
    const firstOnOpenLine = !src.slice(open + 1, first).includes('\n');
    const items = firstOnOpenLine ? `\n  ${head.trimStart()}` : head;
    list = `${items}${src[last] === ',' ? '' : ','}${tail}\n${line}\n`;
  }
  const registered = `${src.slice(0, open + 1)}${list}${src.slice(close)}`;
  return usesFileUrlPaths(src) ? withFileUrlImport(registered) : registered;
}

export function extensionsConfigFile(root: string): string {
  const found = EXTENSIONS_CONFIG_LOCATIONS.map((rel) => join(root, rel)).find((file) =>
    existsSync(file),
  );
  if (found === undefined) {
    throw new Error(
      `No extensions.config.ts at ${EXTENSIONS_CONFIG_LOCATIONS.join(' or ')} under ${root}. ` +
        'Run the generator from the repo root that holds it.',
    );
  }
  return found;
}

export const extensionsDir = (root: string): string =>
  relative(root, join(dirname(extensionsConfigFile(root)), 'extensions'));

export function registerExtension(root: string, id: string, importPath: string): string {
  const file = extensionsConfigFile(root);
  const src = readFileSync(file, 'utf8');
  if (src.includes(`id: '${id}'`)) {
    return `${file} already has '${id}'`;
  }
  const registered = appendExtension(src, id, importPath);
  const home = /defineServices\(extensions, \{\s*services: \[\s*'([^']+)'/.exec(registered)?.[1];
  writeFileSync(
    file,
    home === undefined
      ? registered
      : registered.replace(/(\n\s*placement: \{)/, `$1\n    ${placementKey(id)}: '${home}',`),
  );
  return home === undefined
    ? `registered '${id}' in ${file}`
    : `registered '${id}' in ${file}, placed on the '${home}' service`;
}
