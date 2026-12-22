import ts from 'typescript';
import { type ClassPlan, DEPS, type Shape, mirroredFieldRead } from './class-shape.js';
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
    : isOurClass(shape, shape.checker.getTypeAtLocation(node.expression));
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

function receiverArgument(rewrite: Rewrite, access: MemberAccess) {
  if (!rewrite.shape.needsDeps.has(access.name.text)) {
    return [];
  }
  return [isThis(access.expression) ? DEPS : renderNode(rewrite, access.expression)];
}

function renderCall(rewrite: Rewrite, node: ts.CallExpression, access: MemberAccess) {
  const render = (item: ts.Node) => renderNode(rewrite, item);
  const method = access.name.text;
  if (node.questionDotToken || access.questionDotToken) {
    report(rewrite, node, `optional call of ${method}`);
  }
  const name = useFunction(rewrite, node, method);
  const args = [...receiverArgument(rewrite, access), ...node.arguments.map(render)];
  const types = node.typeArguments ? `<${node.typeArguments.map(render).join(', ')}>` : '';
  return `${name}${types}(${args.join(', ')})`;
}

function renderConstruction(rewrite: Rewrite, node: ts.NewExpression) {
  const { construction } = rewrite.shape;
  const args = (node.arguments ?? []).map((item) => renderNode(rewrite, item));
  if (construction.kind === 'factory') {
    rewrite.used.add(construction.name);
    return `${construction.name}(${args.join(', ')})`;
  }
  if (construction.kind === 'object') {
    return args[0] ?? '{}';
  }
  const { names } = construction;
  const fields = args.map((arg, index) => (arg === names[index] ? arg : `${names[index]}: ${arg}`));
  const literal = `{ ${fields.join(', ')} }`;
  return ts.isArrowFunction(node.parent) && node.parent.body === node ? `(${literal})` : literal;
}

function renderMember(rewrite: Rewrite, node: ts.Node) {
  const access = ts.isCallExpression(node) ? methodAccess(rewrite, node.expression) : undefined;
  if (ts.isCallExpression(node) && access && !isGetter(rewrite, access.name.text)) {
    return renderCall(rewrite, node, access);
  }
  const member = methodAccess(rewrite, node);
  if (member && isGetter(rewrite, member.name.text)) {
    const name = useFunction(rewrite, node, member.name.text);
    return `${name}(${receiverArgument(rewrite, member).join('')})`;
  }
  if (member) {
    report(rewrite, node, `${node.getText(rewrite.from)} is passed as a value`);
  }
  return undefined;
}

function renderClassReference(rewrite: Rewrite, node: ts.Node) {
  const { from, plan, shape, used } = rewrite;
  if (ts.isExportSpecifier(node) && node.getText(from) === plan.class) {
    const factory = shape.construction.kind === 'factory' ? [shape.construction.name] : [];
    return [...factory, `type ${plan.deps}`].join(', ');
  }
  const isOurs = () => isOurClass(shape, shape.checker.getTypeAtLocation(node));
  if (ts.isNewExpression(node)) {
    const isNamed = shape.checker.getSymbolAtLocation(node.expression) !== undefined;
    return isNamed && isOurs() ? renderConstruction(rewrite, node) : undefined;
  }
  const isType = ts.isTypeReferenceNode(node) && node.typeName.getText(from) === plan.class;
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
    mirroredFieldRead(node) ?? renderMember(rewrite, node) ?? renderClassReference(rewrite, node);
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
