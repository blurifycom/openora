import ts from 'typescript';
import type { ClassPlan } from './class-shape.js';
import { directivesOf, statementNames } from './project.js';

export type Sources = ReadonlyMap<string, string>;
type Units = Map<string, string[]>;
type Callable = ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.FunctionDeclaration;
type Names = ReadonlyMap<string, ReadonlySet<string>>;
type Naming = {
  planByClass: ReadonlyMap<string, ClassPlan>;
  methods: Names;
  getters: Names;
  takesDeps: ReadonlySet<string>;
  factories: ReadonlyMap<string, string>;
  positions: ReadonlyMap<string, readonly string[]>;
  own?: ClassPlan;
};

const DEPS = 'deps';
const EITHER = ' or ';
const SEPARATOR = '\u0000';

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
  const methods = new Map<string, Set<string>>();
  const getters = new Map<string, Set<string>>();
  const positions = new Map<string, string[]>();
  for (const statement of before.flatMap((file) => [...file.statements])) {
    const plan = ts.isClassDeclaration(statement) && planByClass.get(statement.name?.text ?? '');
    if (!plan) {
      continue;
    }
    const ctor = statement.members.find(ts.isConstructorDeclaration);
    const isBag = ctor?.parameters.some(({ modifiers }) => !modifiers) ?? true;
    if (ctor && !isBag) {
      positions.set(
        plan.deps,
        ctor.parameters.map(({ name }) => name.getText()),
      );
    }
    for (const member of statement.members.filter(splitMember)) {
      const name = member.name.getText();
      const names = ts.isMethodDeclaration(member) ? methods : getters;
      names.set(name, (names.get(name) ?? new Set()).add(plan.rename?.[name] ?? name));
    }
  }
  const converted = new Set([...methods.values(), ...getters.values()].flatMap((set) => [...set]));
  const depsTypes = new Set(plans.map((plan) => plan.deps));
  const functions = after.flatMap((file) => [...file.statements]).filter(ts.isFunctionDeclaration);
  const declared = new Set(functions.map((item) => item.name?.text));
  const factories = plans.flatMap(({ deps, port }): [string, string][] => [
    ...(declared.has(`create${deps}`) ? [[`create${deps}`, deps] as [string, string]] : []),
    ...(port ? [[port, deps] as [string, string]] : []),
  ]);
  const takesDeps = functions
    .filter(({ parameters: [first] }) => {
      const isDeps = first?.name.getText() === DEPS;
      return isDeps && depsTypes.has(first.type?.getText() ?? '');
    })
    .flatMap((item) => (item.name && converted.has(item.name.text) ? [item.name.text] : []));
  return {
    planByClass,
    methods,
    getters,
    takesDeps: new Set(takesDeps),
    factories: new Map(factories),
    positions,
  };
}

const isThis = (node: ts.Node) => node.kind === ts.SyntaxKind.ThisKeyword;

function functionNames(
  access: ts.PropertyAccessExpression,
  names: Names,
  { own, takesDeps }: Naming,
) {
  const method = access.name.text;
  const known = [...(names.get(method) ?? [])];
  if (isThis(access.expression)) {
    return known.length > 0 ? [own?.rename?.[method] ?? method] : [];
  }
  return known.filter((name) => takesDeps.has(name));
}

const guarded = (receiver: string[], call: string[], isOptional: boolean) =>
  isOptional ? [...receiver, '&&', ...call] : call;

function propertyTokens(node: ts.PropertyAccessExpression, naming: Naming) {
  const getters = functionNames(node, naming.getters, naming);
  if (getters.length > 0) {
    const receiver = tokensOf(node.expression, naming);
    const isBound = getters.some((name) => naming.takesDeps.has(name));
    const call = [getters.join(EITHER), '(', ...(isBound ? [...receiver, ','] : []), ')'];
    return guarded(receiver, call, node.questionDotToken !== undefined);
  }
  if (ts.isIdentifier(node.expression) && naming.planByClass.has(node.expression.text)) {
    return [node.name.text];
  }
  const dot = node.questionDotToken ? '?.' : '.';
  return [...tokensOf(node.expression, naming), dot, node.name.text];
}

function convertedCallee(node: ts.CallExpression, naming: Naming) {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) {
    return undefined;
  }
  const names = functionNames(callee, naming.methods, naming);
  if (names.length === 0) {
    return undefined;
  }
  const isBound = names.some((name) => naming.takesDeps.has(name));
  return {
    name: names.join(EITHER),
    receiver: isBound ? [callee.expression] : [],
    guard: callee.questionDotToken ? tokensOf(callee.expression, naming) : undefined,
  };
}

function constructionTokens(
  { arguments: args = [] }: Pick<ts.NewExpression, 'arguments'>,
  deps: string,
  naming: Naming,
) {
  const isBuilt = [...naming.factories.values()].includes(deps);
  const names = naming.positions.get(deps);
  if (!isBuilt && names) {
    const fields = args.map((item, at) => {
      const value = tokensOf(item, naming);
      return value.join('') === names[at] ? value : [names[at] ?? '', ':', ...value];
    });
    return ['{', ...fields.flatMap((field, at) => (at === 0 ? field : [',', ...field])), '}'];
  }
  const [only] = args;
  if (!isBuilt && only && args.length === 1) {
    return tokensOf(only, naming);
  }
  return ['new', deps, '(', ...args.flatMap((item) => [...tokensOf(item, naming), ',']), ')'];
}

function guardedStatementTokens(node: ts.ExpressionStatement, naming: Naming) {
  const isAwaited = ts.isAwaitExpression(node.expression);
  const call = isAwaited ? (node.expression as ts.AwaitExpression).expression : node.expression;
  const guard = ts.isCallExpression(call) ? convertedCallee(call, naming)?.guard : undefined;
  if (!guard) {
    return undefined;
  }
  const run = tokensOf(call, naming).slice(guard.length + 1);
  return ['if', '(', ...guard, ')', '{', ...(isAwaited ? ['await'] : []), ...run, ';', '}'];
}

function callTokens(node: ts.CallExpression, naming: Naming) {
  const built = naming.factories.get(node.expression.getText());
  if (built) {
    return constructionTokens(node, built, naming);
  }
  const converted = convertedCallee(node, naming);
  const args = [...(converted?.receiver ?? []), ...node.arguments];
  const tokens = [
    ...(converted ? [converted.name] : tokensOf(node.expression, naming)),
    node.questionDotToken ? '?.' : '',
    ...(node.typeArguments ?? []).flatMap((item) => ['<', ...tokensOf(item, naming), '>']),
    '(',
    ...args.flatMap((item) => [...tokensOf(item, naming), ',']),
    ')',
  ];
  return guarded(converted?.guard ?? [], tokens, converted?.guard !== undefined);
}

function isGuardedCall(node: ts.Expression) {
  return (
    ts.isSatisfiesExpression(node) ||
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      ts.isCallExpression(node.right) &&
      node.right.arguments[0]?.getText() === node.left.getText())
  );
}

function convertedTokens(node: ts.Node, naming: Naming) {
  if (ts.isNewExpression(node)) {
    const plan = naming.planByClass.get(node.expression.getText());
    return plan && constructionTokens(node, plan.deps, naming);
  }
  if (ts.isTypeReferenceNode(node)) {
    const [, port = ''] = /^ReturnType<typeof (\w+)>$/.exec(node.getText()) ?? [];
    const deps = naming.factories.get(port);
    return deps ? [deps] : undefined;
  }
  if (ts.isSatisfiesExpression(node)) {
    const isDeps = [...naming.planByClass.values()].some(
      ({ deps }) => deps === node.type.getText(),
    );
    return isDeps ? tokensOf(node.expression, naming) : undefined;
  }
  if (ts.isParenthesizedExpression(node)) {
    return isGuardedCall(node.expression) ? tokensOf(node.expression, naming) : undefined;
  }
  if (ts.isTypeQueryNode(node)) {
    const [, method] = /^this\.(\w+)$/.exec(node.exprName.getText()) ?? [];
    return method ? ['typeof', naming.own?.rename?.[method] ?? method] : undefined;
  }
  return ts.isExpressionStatement(node) ? guardedStatementTokens(node, naming) : undefined;
}

function tokensOf(node: ts.Node, naming: Naming): string[] {
  const converted = convertedTokens(node, naming);
  if (converted) {
    return converted;
  }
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
    const constants = statement.members
      .filter(ts.isPropertyDeclaration)
      .filter((node) => node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword))
      .map((node): [string, string[]] => [
        node.name.getText(),
        [
          'const',
          ...node
            .getChildren()
            .filter((child) => child.kind !== ts.SyntaxKind.SyntaxList)
            .flatMap((child) => tokensOf(child, naming))
            .filter((token) => token !== ';'),
        ],
      ]);
    const functions = statement.members.filter(splitMember).map((member): [string, string[]] => {
      const name = member.name.getText();
      return [
        plan.rename?.[name] ?? name,
        [directivesOf(member), ...functionTokens(member, { ...naming, own: plan })],
      ];
    });
    return [...constants, ...functions];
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
      units.set(name, [...(units.get(name) ?? []), tokens.filter(Boolean).join(SEPARATOR)]);
    }
  }
  return units;
}

const isSameToken = (left = '', right = '') => left === right || left.split(EITHER).includes(right);

const isSameBody = (left: string, right: string) => {
  const [before, after] = [left.split(SEPARATOR), right.split(SEPARATOR)];
  return (
    before.length === after.length && before.every((token, at) => isSameToken(token, after[at]))
  );
};

const isSame = (left: string[] = [], right: string[] = []) =>
  left.length === right.length &&
  left.every((item) => right.some((other) => isSameBody(item, other))) &&
  right.every((item) => left.some((other) => isSameBody(other, item)));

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
