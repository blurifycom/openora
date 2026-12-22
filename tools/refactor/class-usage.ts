import ts from 'typescript';
import { type ClassPlan, DEPS, type Shape, membersOf, mirroredFieldRead } from './class-shape.js';
import { type Project, applyEdits } from './project.js';

export type Rewrite = {
  project: Project;
  plan: ClassPlan;
  shape: Shape;
  problems: string[];
  from: ts.SourceFile;
  used: Set<string>;
};

type MemberAccess = ts.PropertyAccessExpression;

export const functionName = ({ plan }: Rewrite, method: string) => plan.rename?.[method] ?? method;

function isGetter({ shape }: Rewrite, method: string) {
  const node = shape.methods.get(method)?.node;
  return node !== undefined && ts.isGetAccessorDeclaration(node);
}

function report({ project, problems }: Rewrite, node: ts.Node, message: string) {
  const from = node.getSourceFile();
  const { line } = from.getLineAndCharacterOfPosition(node.getStart(from));
  problems.push(`${project.rel(from.fileName)}:${line + 1} ${message}`);
}

function isOurClass(shape: Shape, type: ts.Type): boolean {
  return (
    type.symbol === shape.symbol ||
    (type.isUnion() && type.types.some((item) => isOurClass(shape, item)))
  );
}

const isThis = (node: ts.Node) => node.kind === ts.SyntaxKind.ThisKeyword;

function isInsideClass({ shape }: Rewrite, node: ts.Node) {
  return ts.findAncestor(node, (parent) => parent === shape.declaration) !== undefined;
}

function methodAccess(rewrite: Rewrite, node: ts.Node): MemberAccess | undefined {
  const { shape } = rewrite;
  if (!ts.isPropertyAccessExpression(node) || !shape.methods.has(node.name.text)) {
    return undefined;
  }
  const isOurs = isThis(node.expression)
    ? isInsideClass(rewrite, node)
    : rewrite.plan.port === undefined &&
      isOurClass(shape, shape.checker.getTypeAtLocation(node.expression));
  return isOurs ? node : undefined;
}

function useFunction(rewrite: Rewrite, node: ts.Node, method: string) {
  const name = functionName(rewrite, method);
  const found = rewrite.shape.checker.resolveName(name, node, ts.SymbolFlags.Value, true);
  const isAmbient = found?.declarations?.every(
    (item) => item.getSourceFile().isDeclarationFile || item.parent === undefined,
  );
  if (found && !isAmbient) {
    report(rewrite, node, `"${name}" is already bound here, add a rename for it`);
  }
  rewrite.used.add(name);
  return name;
}

const isPath = (node: ts.Node): boolean =>
  ts.isIdentifier(node) ||
  isThis(node) ||
  (ts.isPropertyAccessExpression(node) && !node.questionDotToken && isPath(node.expression));

function optionalReceiver(rewrite: Rewrite, access: MemberAccess, call: ts.CallExpression) {
  if (!access.questionDotToken) {
    return undefined;
  }
  const method = access.name.text;
  if (call.questionDotToken) {
    report(rewrite, call, `optional call of ${method}`);
  }
  return renderNode(rewrite, access.expression);
}

function renderOptionalStatement(rewrite: Rewrite, node: ts.Node) {
  if (!ts.isExpressionStatement(node)) {
    return undefined;
  }
  const isAwaited = ts.isAwaitExpression(node.expression);
  const call = isAwaited ? (node.expression as ts.AwaitExpression).expression : node.expression;
  const access = ts.isCallExpression(call) ? methodAccess(rewrite, call.expression) : undefined;
  const receiver =
    ts.isCallExpression(call) && access ? optionalReceiver(rewrite, access, call) : undefined;
  if (!ts.isCallExpression(call) || !access || receiver === undefined) {
    return undefined;
  }
  const base = rewrite.plan.deps.replace(/Deps$/, '');
  const name = isPath(access.expression)
    ? receiver
    : `${base.charAt(0).toLowerCase()}${base.slice(1)}`;
  const own = rewrite.shape.needsDeps.has(access.name.text) ? [name] : [];
  const args = [...own, ...call.arguments.map((item) => renderNode(rewrite, item))].join(', ');
  const run = `${useFunction(rewrite, node, access.name.text)}(${args})`;
  const guarded = `if (${name}) {\n${isAwaited ? 'await ' : ''}${run};\n}`;
  return name === receiver ? guarded : `const ${name} = ${receiver};\n${guarded}`;
}

function receiverArgument(rewrite: Rewrite, access: MemberAccess) {
  if (!rewrite.shape.needsDeps.has(access.name.text)) {
    return [];
  }
  return [isThis(access.expression) ? DEPS : renderNode(rewrite, access.expression)];
}

function renderCall(rewrite: Rewrite, node: ts.CallExpression, access: MemberAccess) {
  const render = (item: ts.Node) => renderNode(rewrite, item);
  const method = access.name.text;
  const optional = optionalReceiver(rewrite, access, node);
  if (optional !== undefined && !isPath(access.expression)) {
    report(rewrite, node, `optional call of ${method} on a value that is not a plain name`);
  }
  const name = useFunction(rewrite, node, method);
  const args = [...receiverArgument(rewrite, access), ...node.arguments.map(render)];
  const types = node.typeArguments ? `<${node.typeArguments.map(render).join(', ')}>` : '';
  const call = `${name}${types}(${args.join(', ')})`;
  return optional === undefined ? call : `(${optional} && ${call})`;
}

function isUntyped(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isVariableDeclaration(parent)) {
    return parent.type === undefined;
  }
  if (ts.isReturnStatement(parent)) {
    const owner = ts.findAncestor(parent, ts.isFunctionLike);
    return owner?.type === undefined;
  }
  return ts.isArrowFunction(parent) && parent.type === undefined;
}

function withDepsType(rewrite: Rewrite, node: ts.NewExpression, literal: string) {
  if (!literal.startsWith('{') || !isUntyped(node)) {
    return literal;
  }
  rewrite.used.add(`type ${rewrite.plan.deps}`);
  return `${literal} satisfies ${rewrite.plan.deps}`;
}

function renderConstruction(rewrite: Rewrite, node: ts.NewExpression) {
  const { construction } = rewrite.shape;
  const isBody = ts.isArrowFunction(node.parent) && node.parent.body === node;
  const asBody = (literal: string) => {
    const typed = withDepsType(rewrite, node, literal);
    return isBody && literal.startsWith('{') ? `(${typed})` : typed;
  };
  const args = (node.arguments ?? []).map((item) => renderNode(rewrite, item));
  const { port } = rewrite.plan;
  if (port) {
    rewrite.used.add(port);
    return `${port}(${args.join(', ')})`;
  }
  if (construction.kind === 'factory') {
    rewrite.used.add(construction.name);
    return `${construction.name}(${args.join(', ')})`;
  }
  if (construction.kind === 'object') {
    return asBody(args[0] ?? '{}');
  }
  const { names } = construction;
  const fields = args.map((arg, index) => (arg === names[index] ? arg : `${names[index]}: ${arg}`));
  const literal = `{ ${fields.join(', ')} }`;
  return asBody(literal);
}

function renderMember(rewrite: Rewrite, node: ts.Node) {
  const access = ts.isCallExpression(node) ? methodAccess(rewrite, node.expression) : undefined;
  if (ts.isCallExpression(node) && access && !isGetter(rewrite, access.name.text)) {
    return renderCall(rewrite, node, access);
  }
  const member = methodAccess(rewrite, node);
  if (member && isGetter(rewrite, member.name.text)) {
    const name = useFunction(rewrite, node, member.name.text);
    const receiver = receiverArgument(rewrite, member).join('');
    return member.questionDotToken
      ? `(${receiver} && ${name}(${receiver}))`
      : `${name}(${receiver})`;
  }
  if (member) {
    report(rewrite, node, `${node.getText(rewrite.from)} is passed as a value`);
  }
  return undefined;
}

function renderConstant({ from, plan, shape, used }: Rewrite, node: ts.Node) {
  if (!ts.isPropertyAccessExpression(node) || node.expression.getText(from) !== plan.class) {
    return undefined;
  }
  const name = node.name.text;
  const isConstant = membersOf(shape.declaration, shape.file).constants.some(
    (item) => item.name.getText(shape.file) === name,
  );
  if (isConstant) {
    used.add(name);
  }
  return isConstant ? name : undefined;
}

function renderMethodType(rewrite: Rewrite, node: ts.Node) {
  const [, method] =
    (ts.isTypeQueryNode(node) && /^this\.(\w+)$/.exec(node.exprName.getText(rewrite.from))) || [];
  return method && rewrite.shape.methods.has(method) && isInsideClass(rewrite, node)
    ? `typeof ${useFunction(rewrite, node, method)}`
    : undefined;
}

function renderClassReference(rewrite: Rewrite, node: ts.Node) {
  const { from, plan, shape, used } = rewrite;
  if (ts.isExportSpecifier(node) && node.getText(from) === plan.class) {
    if (plan.port) {
      return plan.port;
    }
    const factory = shape.construction.kind === 'factory' ? [shape.construction.name] : [];
    return [...factory, `type ${plan.deps}`].join(', ');
  }
  const isOurs = () => isOurClass(shape, shape.checker.getTypeAtLocation(node));
  if (ts.isNewExpression(node)) {
    const isNamed = shape.checker.getSymbolAtLocation(node.expression) !== undefined;
    return isNamed && isOurs() ? renderConstruction(rewrite, node) : undefined;
  }
  const isType = ts.isTypeReferenceNode(node) && node.typeName.getText(from) === plan.class;
  if (isType && isOurs() && plan.port) {
    used.add(plan.port);
    return `ReturnType<typeof ${plan.port}>`;
  }
  if (isType && isOurs()) {
    used.add(`type ${plan.deps}`);
    return plan.deps;
  }
  return undefined;
}

function replacement(rewrite: Rewrite, node: ts.Node) {
  if (ts.isImportDeclaration(node)) {
    return node.getText(rewrite.from);
  }
  const replaced =
    mirroredFieldRead(node) ??
    renderOptionalStatement(rewrite, node) ??
    renderMember(rewrite, node) ??
    renderConstant(rewrite, node) ??
    renderMethodType(rewrite, node) ??
    renderClassReference(rewrite, node);
  return replaced ?? (isThis(node) && isInsideClass(rewrite, node) ? DEPS : undefined);
}

export function renderNode(rewrite: Rewrite, node: ts.Node): string {
  const replaced = replacement(rewrite, node);
  if (replaced !== undefined) {
    return replaced;
  }
  const { from } = rewrite;
  const start = node.getStart(from);
  const children: ts.Node[] = [];
  ts.forEachChild(node, (child) => {
    children.push(child);
  });
  const edits = children
    .map((child) => ({
      start: child.getStart(from) - start,
      end: child.end - start,
      text: renderNode(rewrite, child),
    }))
    .filter((edit) => edit.text !== from.text.slice(start + edit.start, start + edit.end));
  return applyEdits(from.text.slice(start, node.end), edits);
}
