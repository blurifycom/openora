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

const homeServiceRe = /defineServices\(\s*extensions\s*,\s*\{\s*services:\s*\[\s*'([^']+)'/;
const placementOpenRe = /(\n\s*placement:\s*\{)/;
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function placedService(src: string, id: string): string | undefined {
  const open = placementOpenRe.exec(src);
  if (open === null) {
    return undefined;
  }
  const start = open.index + open[0].length;
  const body = src.slice(start, src.indexOf('}', start));
  const key = escapeRe(id);
  return new RegExp(`(?:^|[\\s,])(?:${key}|'${key}'|"${key}")\\s*:\\s*['"]([^'"]+)['"]`).exec(
    body,
  )?.[1];
}

function firstService(src: string): string {
  const first = homeServiceRe.exec(src)?.[1];
  if (first === undefined || !placementOpenRe.test(src)) {
    throw new Error(
      'extensions.config.ts calls defineServices( but the generator cannot read its first service or its ' +
        "placement object. Write it as `defineServices(extensions, { services: ['<name>', ...], " +
        'placement: { ... } })` with single-quoted names, or register the overlay by hand.',
    );
  }
  return first;
}

export function assertExtensionList(src: string): void {
  listBounds(src);
  if (src.includes('defineServices(')) {
    firstService(src);
  }
}

function homeService(src: string, dependsOn: string | undefined): string {
  const first = firstService(src);
  if (dependsOn === undefined || dependsOn === '') {
    return first;
  }
  const placed = placedService(src, dependsOn);
  if (placed === undefined) {
    throw new Error(
      `extensions.config.ts has no placement for '${dependsOn}', which the overlay depends on, so the ` +
        'generator cannot tell which service to place it on. Check the dependsOn id against the ' +
        'plugin list and its placement, or register the overlay by hand.',
    );
  }
  return placed;
}

export function registerExtension(
  root: string,
  id: string,
  importPath: string,
  dependsOn?: string,
): string {
  const file = extensionsConfigFile(root);
  const src = readFileSync(file, 'utf8');
  if (src.includes(`id: '${id}'`)) {
    return `${file} already has '${id}'`;
  }
  if (!src.includes('defineServices(')) {
    writeFileSync(file, appendExtension(src, id, importPath));
    return `registered '${id}' in ${file}`;
  }
  const home = homeService(src, dependsOn);
  const registered = appendExtension(src, id, importPath);
  writeFileSync(
    file,
    registered.replace(placementOpenRe, `$1\n    ${placementKey(id)}: '${home}',`),
  );
  return `registered '${id}' in ${file}, placed on the '${home}' service`;
}
