import ts from 'typescript';

const ROUTE_BUILDERS = new Set(['handler', 'route', 'input', 'output', 'errors']);

const composesGroups = (file: string) => /\/(?:contract|router)\/index\.ts$/.test(file);

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node)
    ? unwrap(node.expression)
    : node;
}

function isReference(node: ts.Expression): boolean {
  return (
    ts.isIdentifier(node) ||
    (ts.isPropertyAccessExpression(node) &&
      !ROUTE_BUILDERS.has(node.name.text) &&
      (isReference(node.expression) ||
        (ts.isCallExpression(node.expression) && isCompositionValue(node.expression))))
  );
}

function isZod(node: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(node)
    ? isZod(node.expression)
    : ts.isIdentifier(node) && node.text === 'z';
}

function isCompositionValue(wrapped: ts.Expression): boolean {
  const node = unwrap(wrapped);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(
      (property) =>
        ts.isShorthandPropertyAssignment(property) ||
        (ts.isSpreadAssignment(property) && isCompositionValue(property.expression)) ||
        (ts.isPropertyAssignment(property) && isCompositionValue(property.initializer)),
    );
  }
  if (ts.isCallExpression(node)) {
    return (
      isReference(node.expression) &&
      !isZod(node.expression) &&
      node.arguments.every(isCompositionValue)
    );
  }
  return ts.isStringLiteral(node) || isReference(node);
}

function isCompositionType(node: ts.TypeNode): boolean {
  return ts.isIntersectionTypeNode(node)
    ? node.types.every(isCompositionType)
    : ts.isTypeReferenceNode(node);
}

function isComposition(node: ts.Statement): boolean {
  if (ts.isVariableStatement(node)) {
    return node.declarationList.declarations.every(
      ({ initializer }) => initializer !== undefined && isCompositionValue(initializer),
    );
  }
  if (ts.isReturnStatement(node)) {
    return node.expression !== undefined && isCompositionValue(node.expression);
  }
  if (ts.isFunctionDeclaration(node)) {
    return node.body?.statements.every(isComposition) ?? true;
  }
  return ts.isTypeAliasDeclaration(node) && isCompositionType(node.type);
}

export function countIndexDeclarations(file: string, source: ts.SourceFile): number {
  if (!file.endsWith('/index.ts')) {
    return 0;
  }
  return source.statements.filter(
    (statement) =>
      !ts.isImportDeclaration(statement) &&
      !ts.isExportDeclaration(statement) &&
      !(composesGroups(file) && isComposition(statement)),
  ).length;
}

export function declaredExports(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    const kinds = new Set(modifiers.map(({ kind }) => kind));
    if (!kinds.has(ts.SyntaxKind.ExportKeyword) || kinds.has(ts.SyntaxKind.DefaultKeyword)) {
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name)) {
          names.add(name.text);
        }
      }
    } else if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      if (statement.name) {
        names.add(statement.name.text);
      }
    }
  }
  return names;
}
