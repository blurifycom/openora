import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { statementNames } from './project.js';

const [target, symbol] = process.argv.slice(2);
if (!target) {
  process.stderr.write('usage: pnpm outline <file|dir> [symbol]\n');
  process.exit(2);
}
const paths = statSync(target).isDirectory()
  ? execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', target], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.ts$|\/drizzle\//.test(path))
  : [target];

for (const path of paths) {
  const text = readFileSync(path, 'utf8');
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lineOf = (position: number) => file.getLineAndCharacterOfPosition(position).line + 1;
  const span = (node: ts.Node) => `${lineOf(node.getStart(file))}-${lineOf(node.end)}`;
  const callsOf = (node: ts.Node, names: ReadonlySet<string>) => {
    const calls = new Set<string>();
    const visit = (child: ts.Node) => {
      if (ts.isIdentifier(child) && names.has(child.text)) {
        calls.add(child.text);
      }
      ts.forEachChild(child, visit);
    };
    ts.forEachChild(node, visit);
    return calls;
  };
  const topLevel = file.statements.flatMap((node) =>
    statementNames(node).map((name) => ({ name, node: node as ts.Node })),
  );
  const members = file.statements
    .filter(ts.isClassDeclaration)
    .flatMap((node) =>
      node.members
        .filter((member) => ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member))
        .map((member) => ({ name: member.name.getText(file), node: member as ts.Node })),
    );
  const units = [...topLevel, ...members];
  const names = new Set(units.map((unit) => unit.name));
  const rows = units
    .filter((unit) => !symbol || unit.name === symbol)
    .map(({ name, node }) => {
      const isMember = ts.isClassElement(node);
      const uses = ts.isClassDeclaration(node)
        ? []
        : [...callsOf(node, names)].filter((used) => used !== name);
      return `${isMember ? '  ' : ''}${name} ${span(node)}${uses.length > 0 ? ` -> ${uses.join(', ')}` : ''}`;
    });
  if (rows.length > 0) {
    process.stdout.write(`${path} (${lineOf(text.length)})\n${rows.join('\n')}\n`);
  }
}
