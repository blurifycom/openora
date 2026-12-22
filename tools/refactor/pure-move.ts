import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import type { ClassPlan } from './class-to-functions.js';
import { statementNames } from './project.js';

type Manifest = { package: string; module: string; classes?: ClassPlan[]; rewritten?: string[] };
type Units = Map<string, string[]>;

const [manifestPath, base = 'HEAD'] = process.argv.slice(2);
if (!manifestPath) {
  process.stderr.write('usage: pnpm check:pure-move <manifest.json> [base-ref]\n');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
const plans = manifest.classes ?? [];
const planByClass = new Map(plans.map((plan) => [plan.class, plan]));

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const lines = (text: string) => text.split('\n').filter((line) => /\.tsx?$/.test(line));
const paths = [
  ...new Set([
    ...lines(git('diff', '--name-only', base, '--', manifest.package)),
    ...lines(git('ls-files', '--others', '--exclude-standard', '--', manifest.package)),
  ]),
];
const parse = (path: string, text: string) =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
const atBase = (path: string) => {
  try {
    return execFileSync('git', ['show', `${base}:${path}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return '';
  }
};
const baseFiles = paths.map((path) => parse(path, atBase(path)));
const headFiles = paths.map((path) =>
  parse(path, existsSync(path) ? readFileSync(path, 'utf8') : ''),
);

const renames = new Map<string, string>();
const methods = new Set<string>();
const getters = new Set<string>();
for (const file of baseFiles) {
  for (const statement of file.statements) {
    const plan = ts.isClassDeclaration(statement) && planByClass.get(statement.name?.text ?? '');
    if (!plan || !ts.isClassDeclaration(statement)) {
      continue;
    }
    for (const member of statement.members) {
      if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) {
        const name = member.name.getText(file);
        (ts.isMethodDeclaration(member) ? methods : getters).add(name);
        renames.set(name, plan.rename?.[name] ?? name);
      }
    }
  }
}

function canonical(node: ts.Node, file: ts.SourceFile): string[] {
  if (node.kind === ts.SyntaxKind.ThisKeyword) {
    return ['deps'];
  }
  if (ts.isIdentifier(node)) {
    return [planByClass.get(node.text)?.deps ?? node.text];
  }
  if (ts.isStringLiteral(node)) {
    return [JSON.stringify(node.text)];
  }
  if (ts.isPropertyAccessExpression(node)) {
    const receiver = canonical(node.expression, file);
    if (node.expression.kind === ts.SyntaxKind.ThisKeyword && getters.has(node.name.text)) {
      return [renames.get(node.name.text) ?? node.name.text, '(', ')'];
    }
    const isDeps = receiver.length === 1 && receiver[0] === 'deps';
    return [...(isDeps ? [] : [...receiver, node.questionDotToken ? '?.' : '.']), node.name.text];
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const isMethod = ts.isPropertyAccessExpression(callee) && methods.has(callee.name.text);
    const receiver = isMethod ? [canonical(callee.expression, file)] : [];
    const args = [...receiver, ...node.arguments.map((item) => canonical(item, file))]
      .filter((item) => item.join('') !== 'deps')
      .flatMap((item) => [...item, ',']);
    const name = isMethod
      ? [renames.get(callee.name.text) ?? callee.name.text]
      : canonical(callee, file);
    const types = (node.typeArguments ?? []).flatMap((item) => canonical(item, file));
    return [...name, node.questionDotToken ? '?.' : '', ...types, '(', ...args, ')'];
  }
  const children = node.getChildren(file);
  if (children.length === 0) {
    const text = node.getText(file);
    return text === '' ? [] : [text];
  }
  return children.flatMap((child, index) => {
    const isTrailing = child.kind === ts.SyntaxKind.CommaToken && index === children.length - 1;
    return isTrailing || child.kind === ts.SyntaxKind.JSDoc ? [] : canonical(child, file);
  });
}

function functionTokens(
  node: ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.FunctionDeclaration,
  file: ts.SourceFile,
) {
  const isAsync = node.modifiers?.some((item) => item.kind === ts.SyntaxKind.AsyncKeyword);
  const parameters = node.parameters
    .filter((item) => item.name.getText(file) !== 'deps')
    .flatMap((item) => [...canonical(item, file), ',']);
  return [
    isAsync ? 'async' : '',
    ...(node.typeParameters ?? []).flatMap((item) => canonical(item, file)),
    ...parameters,
    ':',
    ...(node.type ? canonical(node.type, file) : []),
    ...(node.body ? canonical(node.body, file) : []),
  ];
}

function statementTokens(statement: ts.Statement, file: ts.SourceFile) {
  if (ts.isFunctionDeclaration(statement)) {
    return functionTokens(statement, file);
  }
  return statement
    .getChildren(file)
    .filter((child, index) => index > 0 || !child.getText(file).startsWith('export'))
    .flatMap((child) => canonical(child, file))
    .filter((token) => token !== ';');
}

function unitsOf(files: readonly ts.SourceFile[]) {
  const units: Units = new Map();
  const add = (name: string, tokens: string[]) => {
    const text = tokens.filter(Boolean).join(' ');
    units.set(name, [...(units.get(name) ?? []), text]);
  };
  for (const file of files) {
    for (const statement of file.statements) {
      const isSplit =
        ts.isClassDeclaration(statement) && planByClass.has(statement.name?.text ?? '');
      if (isSplit) {
        for (const member of statement.members) {
          if (!ts.isMethodDeclaration(member) && !ts.isGetAccessorDeclaration(member)) {
            continue;
          }
          const name = member.name.getText(file);
          add(renames.get(name) ?? name, functionTokens(member, file));
        }
      } else if (ts.isExportAssignment(statement)) {
        add(`${file.fileName} default`, canonical(statement, file));
      } else if (statementNames(statement).length > 0) {
        add(statementNames(statement).join(','), statementTokens(statement, file));
      } else if (ts.isExpressionStatement(statement)) {
        const title = statement.getText(file).split('\n')[0]?.slice(0, 80);
        add(`${file.fileName} ${title}`, canonical(statement, file));
      }
    }
  }
  return units;
}

const before = unitsOf(baseFiles);
const after = unitsOf(headFiles);
const expected = new Set([
  ...plans.flatMap((plan) => [plan.deps, `create${plan.deps}`]),
  ...(manifest.rewritten ?? []),
]);
const same = (left: string[] = [], right: string[] = []) =>
  left.length === right.length && [...left].sort().join('\n') === [...right].sort().join('\n');
const names = [...new Set([...before.keys(), ...after.keys()])];
const problems = names
  .filter((name) => !same(before.get(name), after.get(name)) && !expected.has(name))
  .map((name) => {
    const isLost = (after.get(name)?.length ?? 0) < (before.get(name)?.length ?? 0);
    const isNew = !before.has(name);
    return `${isNew ? 'new' : isLost ? 'lost' : 'changed'}  ${name}`;
  });
process.stdout.write(
  `${names.length - problems.length} of ${names.length} declarations unchanged\n`,
);
if (problems.length > 0) {
  process.stdout.write(`${problems.sort().join('\n')}\n`);
  process.exit(1);
}
