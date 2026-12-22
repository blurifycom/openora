import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

type Located<T extends ts.Node = ts.Node> = { node: T; file: string };

const sources = new Map<string, ts.SourceFile>();

function sourceOf(file: string): ts.SourceFile {
  const cached = sources.get(file);
  if (cached) {
    return cached;
  }
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  sources.set(file, source);
  return source;
}

function relativeModule(from: string, specifier: ts.Expression | undefined): string | undefined {
  if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) {
    return undefined;
  }
  const base = resolve(dirname(from), specifier.text).replace(/\.js$/, '');
  return [`${base}.ts`, `${base}/index.ts`].find((candidate) => existsSync(candidate));
}

function declarationIn(statement: ts.Statement, name: string): ts.Node | undefined {
  if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
    return statement;
  }
  return ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.find(
        ({ name: declared }) => ts.isIdentifier(declared) && declared.text === name,
      )?.initializer
    : undefined;
}

function importedDeclaration(
  file: string,
  statement: ts.Statement,
  name: string,
): Located | undefined {
  if (!ts.isImportDeclaration(statement)) {
    return undefined;
  }
  const bindings = statement.importClause?.namedBindings;
  const binding =
    bindings && ts.isNamedImports(bindings)
      ? bindings.elements.find((element) => element.name.text === name)
      : undefined;
  const target = binding && relativeModule(file, statement.moduleSpecifier);
  return target
    ? exportedDeclaration(target, (binding.propertyName ?? binding.name).text)
    : undefined;
}

function reexportedDeclaration(
  file: string,
  statement: ts.Statement,
  name: string,
): Located | undefined {
  if (!ts.isExportDeclaration(statement)) {
    return undefined;
  }
  const target = relativeModule(file, statement.moduleSpecifier);
  if (!statement.exportClause) {
    return target ? exportedDeclaration(target, name) : undefined;
  }
  const element = ts.isNamedExports(statement.exportClause)
    ? statement.exportClause.elements.find((candidate) => candidate.name.text === name)
    : undefined;
  return element && target
    ? exportedDeclaration(target, (element.propertyName ?? element.name).text)
    : undefined;
}

export function exportedDeclaration(file: string, name: string): Located | undefined {
  const { statements } = sourceOf(file);
  for (const statement of statements) {
    const node = declarationIn(statement, name);
    if (node) {
      return { node, file };
    }
  }
  for (const statement of statements) {
    const found =
      reexportedDeclaration(file, statement, name) ?? importedDeclaration(file, statement, name);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function resolveName(name: string, from: Located): Located | undefined {
  for (let scope: ts.Node | undefined = from.node; scope; scope = scope.parent) {
    if (ts.isBlock(scope)) {
      for (const statement of scope.statements) {
        const node = declarationIn(statement, name);
        if (node) {
          return { node, file: from.file };
        }
      }
    }
  }
  return exportedDeclaration(from.file, name);
}

function returnedExpressions(fn: ts.Node): ts.Expression[] {
  if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) {
    return [fn.body];
  }
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression) {
      found.push(node.expression);
    } else if (!ts.isFunctionLike(node)) {
      ts.forEachChild(node, visit);
    }
  };
  ts.forEachChild(fn, visit);
  return found;
}

const unwrap = (node: ts.Node): ts.Node =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
    ? unwrap(node.expression)
    : node;

const describe = ({ node, file }: Located): string => {
  const source = sourceOf(file);
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${file}:${line + 1}: ${node.getText(source).split('\n')[0]}`;
};

const propertyKey = (name: ts.PropertyName): string =>
  ts.isStringLiteralLike(name) ? name.text : name.getText();

export function objectKeys(value: Located): string[] {
  const node = unwrap(value.node);
  const here = { node, file: value.file };
  if (ts.isIdentifier(node)) {
    const target = resolveName(node.text, here);
    if (target) {
      return objectKeys(target);
    }
  }
  if (!ts.isObjectLiteralExpression(node)) {
    throw new Error(`[catalog] cannot read the object keys of ${describe(here)}`);
  }
  return node.properties.flatMap((property) =>
    ts.isSpreadAssignment(property)
      ? objectKeys({ node: property.expression, file: value.file })
      : property.name
        ? [propertyKey(property.name)]
        : [],
  );
}

export type RouterTree = { routes: string[]; files: Set<string> };

export function readRouter(router: Located, prefix: string): RouterTree {
  const tree: RouterTree = { routes: [], files: new Set() };

  const readCall = (node: ts.CallExpression, file: string, path: string[]): void => {
    const callee = node.expression;
    if (ts.isIdentifier(callee)) {
      const target = resolveName(callee.text, { node, file });
      if (target && ts.isFunctionLike(target.node)) {
        for (const expression of returnedExpressions(target.node)) {
          read(expression, target.file, path);
        }
        return;
      }
    }
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'handler') {
      tree.routes.push([prefix, ...path].join('.'));
      return;
    }
    const [composed] = node.arguments;
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'router' && composed) {
      read(composed, file, path);
      return;
    }
    throw new Error(`[catalog] cannot follow the routes of ${describe({ node, file })}`);
  };

  const read = (value: ts.Node, file: string, path: string[]): void => {
    tree.files.add(file);
    const node = unwrap(value);
    if (ts.isCallExpression(node)) {
      readCall(node, file, path);
      return;
    }
    if (ts.isIdentifier(node)) {
      const target = resolveName(node.text, { node, file });
      if (target) {
        read(target.node, target.file, path);
        return;
      }
    }
    if (!ts.isObjectLiteralExpression(node)) {
      throw new Error(`[catalog] cannot follow the routes of ${describe({ node, file })}`);
    }
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        read(property.expression, file, path);
      } else if (ts.isPropertyAssignment(property)) {
        read(property.initializer, file, [...path, propertyKey(property.name)]);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        read(property.name, file, [...path, property.name.text]);
      }
    }
  };

  const { node, file } = router;
  if (ts.isFunctionLike(node)) {
    tree.files.add(file);
    for (const expression of returnedExpressions(node)) {
      read(expression, file, []);
    }
  } else {
    read(node, file, []);
  }
  return tree;
}

export function exportedNames(file: string): string[] {
  return sourceOf(file).statements.flatMap((statement) => {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        return statement.exportClause.elements.map(({ name }) => name.text);
      }
      const target = relativeModule(file, statement.moduleSpecifier);
      return target ? exportedNames(target) : [];
    }
    const isExported =
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
    if (!isExported) {
      return [];
    }
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.map(({ name }) => name.getText());
    }
    return ts.isFunctionDeclaration(statement) && statement.name ? [statement.name.text] : [];
  });
}
