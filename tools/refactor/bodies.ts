import ts from 'typescript';
import type { ClassPlan } from './class-shape.js';
import { directivesOf, statementNames } from './project.js';

export type Sources = ReadonlyMap<string, string>;
type Units = Map<string, string[]>;
type Callable = ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.FunctionDeclaration;
type Naming = {
  planByClass: ReadonlyMap<string, ClassPlan>;
  methods: ReadonlyMap<string, string>;
  getters: ReadonlyMap<string, string>;
  takesDeps: ReadonlySet<string>;
};

const DEPS = 'deps';

const parse = (sources: Sources) =>
  [...sources].map(([path, text]) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));

const splitMember = (node: ts.Node) =>
  ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node);

function namingOf(
  before: readonly ts.SourceFile[],
  after: readonly ts.SourceFile[],
  plans: readonly ClassPlan[],
): Naming {
  const planByClass = new Map(plans.map((plan) => [plan.class, plan]));
  const methods = new Map<string, string>();
  const getters = new Map<string, string>();
  for (const statement of before.flatMap((file) => [...file.statements])) {
    const plan = ts.isClassDeclaration(statement) && planByClass.get(statement.name?.text ?? '');
    if (!plan) {
      continue;
    }
    for (const member of statement.members.filter(splitMember)) {
      const name = member.name.getText();
      (ts.isMethodDeclaration(member) ? methods : getters).set(name, plan.rename?.[name] ?? name);
    }
  }
  const converted = new Set([...methods.values(), ...getters.values()]);
  const depsTypes = new Set(plans.map((plan) => plan.deps));
  const takesDeps = after
    .flatMap((file) => [...file.statements])
    .filter(ts.isFunctionDeclaration)
    .filter(({ parameters: [first] }) => {
      const isDeps = first?.name.getText() === DEPS;
      return isDeps && depsTypes.has(first.type?.getText() ?? '');
    })
    .flatMap((item) => (item.name && converted.has(item.name.text) ? [item.name.text] : []));
  return { planByClass, methods, getters, takesDeps: new Set(takesDeps) };
}

const isThis = (node: ts.Node) => node.kind === ts.SyntaxKind.ThisKeyword;

function propertyTokens(node: ts.PropertyAccessExpression, naming: Naming) {
  const getter = isThis(node.expression) ? naming.getters.get(node.name.text) : undefined;
  if (getter) {
    return [getter, '(', ...(naming.takesDeps.has(getter) ? [DEPS, ','] : []), ')'];
  }
  const dot = node.questionDotToken ? '?.' : '.';
  return [...tokensOf(node.expression, naming), dot, node.name.text];
}

function convertedCallee(node: ts.CallExpression, naming: Naming) {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) {
    return undefined;
  }
  const name = naming.methods.get(callee.name.text);
  if (!name || !(isThis(callee.expression) || naming.takesDeps.has(name))) {
    return undefined;
  }
  return { name, receiver: naming.takesDeps.has(name) ? [callee.expression] : [] };
}

function callTokens(node: ts.CallExpression, naming: Naming) {
  const converted = convertedCallee(node, naming);
  const args = [...(converted?.receiver ?? []), ...node.arguments];
  return [
    ...(converted ? [converted.name] : tokensOf(node.expression, naming)),
    node.questionDotToken ? '?.' : '',
    ...(node.typeArguments ?? []).flatMap((item) => ['<', ...tokensOf(item, naming), '>']),
    '(',
    ...args.flatMap((item) => [...tokensOf(item, naming), ',']),
    ')',
  ];
}

function tokensOf(node: ts.Node, naming: Naming): string[] {
  if (isThis(node)) {
    return [DEPS];
  }
  if (ts.isIdentifier(node)) {
    return [naming.planByClass.get(node.text)?.deps ?? node.text];
  }
  if (ts.isStringLiteral(node)) {
    return [JSON.stringify(node.text)];
  }
  if (ts.isPropertyAccessExpression(node)) {
    return propertyTokens(node, naming);
  }
  if (ts.isCallExpression(node)) {
    return callTokens(node, naming);
  }
  const children = node.getChildren();
  if (children.length === 0) {
    return [node.getText()];
  }
  return children.flatMap((child, index) => {
    const isTrailing = child.kind === ts.SyntaxKind.CommaToken && index === children.length - 1;
    return isTrailing || child.kind === ts.SyntaxKind.JSDoc ? [] : tokensOf(child, naming);
  });
}

function functionTokens(node: Callable, naming: Naming) {
  const isConverted = ts.isFunctionDeclaration(node) && naming.takesDeps.has(node.name?.text ?? '');
  const isAsync = node.modifiers?.some((item) => item.kind === ts.SyntaxKind.AsyncKeyword);
  const isGenerator = !ts.isGetAccessorDeclaration(node) && node.asteriskToken;
  return [
    isAsync ? 'async' : '',
    isGenerator ? '*' : '',
    ...(node.typeParameters ?? []).flatMap((item) => tokensOf(item, naming)),
    ...node.parameters
      .slice(isConverted ? 1 : 0)
      .flatMap((item) => [...tokensOf(item, naming), ',']),
    ':',
    ...(node.type ? tokensOf(node.type, naming) : []),
    ...(node.body ? tokensOf(node.body, naming) : []),
  ];
}

function statementTokens(statement: ts.Statement, naming: Naming) {
  if (ts.isFunctionDeclaration(statement)) {
    return functionTokens(statement, naming);
  }
  return statement
    .getChildren()
    .filter((child, index) => index > 0 || !child.getText().startsWith('export'))
    .flatMap((child) => tokensOf(child, naming))
    .filter((token) => token !== ';');
}

function statementUnits(statement: ts.Statement, naming: Naming): [string, string[]][] {
  if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
    return [];
  }
  const plan =
    ts.isClassDeclaration(statement) && naming.planByClass.get(statement.name?.text ?? '');
  if (plan) {
    return statement.members.filter(splitMember).map((member) => {
      const name = member.name.getText();
      return [
        plan.rename?.[name] ?? name,
        [directivesOf(member), ...functionTokens(member, naming)],
      ];
    });
  }
  const names = statementNames(statement).join(',');
  const label = ts.isExportAssignment(statement)
    ? 'default'
    : statement.getText().split('\n')[0]?.slice(0, 80);
  const title = `${statement.getSourceFile().fileName} ${label}`;
  return [[names || title, [directivesOf(statement), ...statementTokens(statement, naming)]]];
}

function unitsOf(files: readonly ts.SourceFile[], naming: Naming) {
  const units: Units = new Map();
  for (const statement of files.flatMap((file) => [...file.statements])) {
    for (const [name, tokens] of statementUnits(statement, naming)) {
      units.set(name, [...(units.get(name) ?? []), tokens.filter(Boolean).join(' ')]);
    }
  }
  return units;
}

const isSame = (left: string[] = [], right: string[] = []) =>
  left.length === right.length && [...left].sort().join('\n') === [...right].sort().join('\n');

export function compareBodies(
  beforeSources: Sources,
  afterSources: Sources,
  plans: readonly ClassPlan[],
) {
  const [beforeFiles, afterFiles] = [parse(beforeSources), parse(afterSources)];
  const naming = namingOf(beforeFiles, afterFiles, plans);
  const [before, after] = [unitsOf(beforeFiles, naming), unitsOf(afterFiles, naming)];
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changed = names
    .filter((name) => !isSame(before.get(name), after.get(name)))
    .map((name) => {
      const lost = (before.get(name)?.length ?? 0) - (after.get(name)?.length ?? 0);
      return { name, kind: before.has(name) ? (lost > 0 ? 'lost' : 'changed') : 'new' };
    });
  return { total: names.length, changed };
}
