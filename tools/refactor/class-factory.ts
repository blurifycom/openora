import ts from 'typescript';
import { DEPS, membersOf, readsSelf } from './class-shape.js';

function constructorParts(
  ctor: ts.ConstructorDeclaration | undefined,
  render: (node: ts.Node) => string,
) {
  const before: string[] = [];
  const assigned: string[] = [];
  for (const statement of ctor?.body?.statements ?? []) {
    const isAssignment =
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(statement.expression.left) &&
      statement.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword;
    if (!isAssignment) {
      before.push(render(statement));
      continue;
    }
    const { left, right } = statement.expression as ts.BinaryExpression;
    const field = (left as ts.PropertyAccessExpression).name.text;
    const value = render(right);
    assigned.push(field === value ? field : `${field}: ${value}`);
  }
  return { before, assigned };
}

export function factoryText(
  declaration: ts.ClassDeclaration,
  file: ts.SourceFile,
  depsName: string,
  name: string,
  render: (node: ts.Node) => string,
) {
  const { ctor, fields } = membersOf(declaration, file);
  const parameters = (ctor?.parameters ?? []).map((node) => {
    const modifiers = ts.getModifiers(node) ?? [];
    const start = modifiers.at(-1)?.end ?? node.getStart(file);
    return file.text.slice(start, node.end).trim();
  });
  const promoted = (ctor?.parameters ?? [])
    .filter((node) => (ts.getModifiers(node) ?? []).length > 0)
    .map((node) => node.name.getText(file));
  const initialized = fields
    .filter((field) => field.initializer)
    .map((field) => `${field.name.getText(file)}: ${field.initializer?.getText(file)}`);
  const { before, assigned } = constructorParts(ctor, render);
  const bag = `{ ${[...promoted, ...initialized, ...assigned].join(', ')} }`;
  const body = readsSelf(ctor, name)
    ? [...before, `const ${DEPS}: ${depsName} = ${bag};`, `return ${DEPS};`]
    : [...before, `return ${bag};`];
  return `export function ${name}(${parameters.join(', ')}): ${depsName} {\n${body.join('\n')}\n}`;
}
