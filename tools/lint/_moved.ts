import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ts from 'typescript';
import type { ClassPlan } from '../refactor/class-shape.js';

export type Offence = { file: string; rule: string; symbol: string; value: number };
export type Move = { from: Offence; to: Offence };
type Renames = Map<string, string>;

export function movedFlag(args: string[]): { isMoved: boolean; renames: Renames } {
  const at = args.indexOf('--moved');
  const manifest = at === -1 ? undefined : args[at + 1];
  if (!manifest || manifest.startsWith('--')) {
    return { isMoved: at !== -1, renames: new Map() };
  }
  const { classes = [] } = JSON.parse(readFileSync(manifest, 'utf8')) as { classes?: ClassPlan[] };
  const renames = classes.flatMap((plan) => [
    [`${plan.class}.constructor`, `create${plan.deps}`] as const,
    ...Object.entries(plan.rename ?? {}).map(
      ([method, name]) => [`${plan.class}.${method}`, name] as const,
    ),
  ]);
  return { isMoved: true, renames: new Map(renames) };
}

const withoutReceiver = (symbol: string) => symbol.replace(/(^|[.:])(?:this|deps)\./g, '$1');

const withoutClass = (symbol: string) => symbol.replace(/^[A-Z]\w*\.(?=.)/, '');

const withRename = (symbol: string, renames: Renames) =>
  symbol.replace(/^[A-Z]\w*\.\w+/, (method) => renames.get(method) ?? method);

const isSameSymbol = (recorded: string, candidate: string, renames: Renames) => {
  const [from, to] = [withoutReceiver(recorded), withoutReceiver(candidate)];
  return [from, withoutClass(from), withRename(from, renames)].includes(to);
};

export const fileSymbol = (file: string) => basename(file);

const isSharedFileName = ({ file, symbol }: Offence) =>
  symbol === fileSymbol(file) && /^(?:index|plugin)\.tsx?$/.test(symbol);

function declaredName(node: ts.Node): string | undefined {
  if (ts.isConstructorDeclaration(node)) {
    return 'constructor';
  }
  const isNamed =
    ts.isFunctionLike(node) ||
    ts.isClassLike(node) ||
    ts.isVariableDeclaration(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node);
  return isNamed ? node.name?.getText() : undefined;
}

function declaredPaths(source: ts.SourceFile): string[] {
  const paths: string[] = [];
  const visit = (node: ts.Node, scope: string[]): void => {
    const name = declaredName(node);
    const path = name ? [...scope, name] : scope;
    if (name) {
      paths.push(path.join('.'));
    }
    ts.forEachChild(node, (child) => visit(child, path));
  };
  visit(source, []);
  return paths;
}

function declaredPart(symbol: string): string {
  const segments = symbol.replace(/:.*$/, '').replace(/#\d+$/, '').split('.');
  const hasCallback = segments.some((segment) => /[(<]/.test(segment));
  const owner = /^[A-Z]/.test(symbol) ? 2 : 1;
  return (hasCallback ? segments.slice(0, owner) : segments).join('.');
}

function isStillThere(root: string, { file, symbol }: Offence): boolean {
  const path = join(root, file);
  if (!existsSync(path)) {
    return false;
  }
  const declared = declaredPart(symbol);
  if (symbol === fileSymbol(file) || /^<?module>?$/.test(declared)) {
    return true;
  }
  const text = readFileSync(path, 'utf8');
  if (!/^[\w$#.]+$/.test(declared)) {
    return text.includes(symbol);
  }
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  return declaredPaths(source).some((name) => name === declared || name.endsWith(`.${declared}`));
}

const show = ({ file, symbol }: Offence) => `${file}:${symbol}`;

export function planMoves(
  root: string,
  stale: Offence[],
  fresh: Offence[],
  renames: Renames = new Map(),
): { moves: Move[]; problems: string[] } {
  const matches = stale
    .filter((record) => !isSharedFileName(record) && !isStillThere(root, record))
    .map((from) => ({
      from,
      targets: fresh.filter(
        (to) =>
          to.rule === from.rule &&
          show(to) !== show(from) &&
          isSameSymbol(from.symbol, to.symbol, renames),
      ),
    }))
    .filter(({ targets }) => targets.length > 0);
  const claims = (target: Offence) =>
    matches.filter(({ targets }) => targets.includes(target)).map(({ from }) => from);

  const moves: Move[] = [];
  const problems: string[] = [];
  for (const { from, targets } of matches) {
    const [to] = targets;
    if (targets.length > 1) {
      problems.push(
        `ambiguous move of ${from.rule} ${show(from)}: it matches ${targets.map(show).join(', ')}`,
      );
    } else if (claims(to).length > 1) {
      problems.push(
        `ambiguous move of ${from.rule} ${show(from)}: ${show(to)} also matches ${claims(to)
          .filter((other) => other !== from)
          .map(show)
          .join(', ')}`,
      );
    } else if (to.value > from.value) {
      problems.push(
        `${from.rule} ${show(from)} moved to ${show(to)} and grew from ${from.value} to ${to.value}`,
      );
    } else {
      moves.push({ from, to });
    }
  }
  return { moves, problems };
}
