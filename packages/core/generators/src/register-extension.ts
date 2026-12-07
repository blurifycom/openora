const listStartRe = /export const extensions = (?:defineExtensions\()?\[/;

export const extensionLine = (id: string, importPath: string): string =>
  `  { id: '${id}', path: '${importPath}' },`;

export const newExtensionsConfig = (id: string, importPath: string): string =>
  ['export const extensions = [', extensionLine(id, importPath), '];', ''].join('\n');

function closingBracket(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '[') {
      depth++;
    } else if (src[i] === ']') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  throw new Error('extensions.config.ts has no closing ] for its extensions list');
}

export function appendExtension(src: string, id: string, importPath: string): string {
  const start = listStartRe.exec(src);
  if (start === null) {
    throw new Error('extensions.config.ts has no `export const extensions = [...]` list');
  }
  const open = start.index + start[0].length - 1;
  const close = closingBracket(src, open);
  const body = src.slice(open + 1, close);
  const items = body.replace(/,?\s*$/, '');
  const line = extensionLine(id, importPath);
  const list =
    items.trim() === ''
      ? `\n${line}\n`
      : body.includes('\n')
        ? `${items},\n${line}\n`
        : `\n  ${items.trim()},\n${line}\n`;
  return `${src.slice(0, open + 1)}${list}${src.slice(close)}`;
}
