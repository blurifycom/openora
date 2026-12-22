import ts from 'typescript';
import { type Project, statementNames } from './project.js';

export type ClassPlan = {
  file: string;
  class: string;
  deps: string;
  rename?: Record<string, string>;
  port?: string;
};

type Field = { name: string; type: string; isOptional: boolean };
const INLINE_IMPORT = /import\(["']([^"']+)["']\)\.(\w+)/g;
type MethodNode = ts.MethodDeclaration | ts.GetAccessorDeclaration;
export type Method = { name: string; node: MethodNode };
type Construction =
  | { kind: 'object' }
  | { kind: 'positional'; names: string[] }
  | { kind: 'factory'; name: string };
export type Shape = {
  path: string;
  file: ts.SourceFile;
  checker: ts.TypeChecker;
  declaration: ts.ClassDeclaration;
  symbol: ts.Symbol;
  methods: Map<string, Method>;
  needsDeps: Set<string>;
  construction: Construction;
};

export const DEPS = 'deps';

const isStatic = (node: ts.PropertyDeclaration) =>
  node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword) ?? false;

export function membersOf(declaration: ts.ClassDeclaration, file: ts.SourceFile) {
  const unsupported = declaration.members.filter(
    (member) =>
      !ts.isMethodDeclaration(member) &&
      !ts.isGetAccessorDeclaration(member) &&
      !ts.isConstructorDeclaration(member) &&
      !ts.isPropertyDeclaration(member),
  );
  if (unsupported.length > 0) {
    throw new Error(`unsupported member: ${unsupported[0]?.getText(file).slice(0, 80)}`);
  }
  const isImplementation = (member: ts.ClassElement): member is MethodNode =>
    (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) &&
    member.body !== undefined;
  return {
    methods: declaration.members.filter(isImplementation),
    ctor: declaration.members.find(ts.isConstructorDeclaration),
    fields: declaration.members.filter(ts.isPropertyDeclaration).filter((node) => !isStatic(node)),
    constants: declaration.members.filter(ts.isPropertyDeclaration).filter(isStatic),
  };
}

function usesThis(node: ts.Node, visit: (access: ts.Node) => boolean): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword) {
    return visit(node.parent);
  }
  return ts.forEachChild(node, (child) => usesThis(child, visit)) ?? false;
}

export function methodsNeedingDeps(methods: Map<string, Method>) {
  const needs = new Set<string>();
  let size = -1;
  while (size !== needs.size) {
    size = needs.size;
    for (const { name, node } of methods.values()) {
      const isDependent = usesThis(node, (access) => {
        const member = ts.isPropertyAccessExpression(access) ? access.name.text : undefined;
        return member === undefined || !methods.has(member) || needs.has(member);
      });
      if (isDependent) {
        needs.add(name);
      }
    }
  }
  return needs;
}

export function fieldsOf(
  declaration: ts.ClassDeclaration,
  file: ts.SourceFile,
  checker: ts.TypeChecker,
) {
  const { ctor, fields } = membersOf(declaration, file);
  const typeText = (node: ts.ParameterDeclaration | ts.PropertyDeclaration) =>
    node.type?.getText(file) ??
    checker.typeToString(checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.NoTruncation);
  const own = fields.map(
    (node): Field => ({
      name: node.name.getText(file),
      type: typeText(node),
      isOptional: node.questionToken !== undefined,
    }),
  );
  const promoted = (ctor?.parameters ?? [])
    .filter((node) => (ts.getModifiers(node) ?? []).length > 0)
    .map(
      (node): Field => ({
        name: node.name.getText(file),
        type: typeText(node),
        isOptional: node.questionToken !== undefined,
      }),
    );
  return [...promoted, ...own];
}

export function withoutInlineImports(text: string) {
  const imports = [...text.matchAll(INLINE_IMPORT)].map(
    ([, specifier, name]) => `import type { ${name} } from '${specifier}';`,
  );
  return { text: text.replace(INLINE_IMPORT, '$2'), imports: [...new Set(imports)] };
}

function constructionOf(
  declaration: ts.ClassDeclaration,
  file: ts.SourceFile,
  depsName: string,
): Construction {
  const { ctor, fields } = membersOf(declaration, file);
  const parameters = ctor?.parameters ?? [];
  const statements = ctor?.body?.statements ?? [];
  const hasInitializers = fields.some((field) => field.initializer);
  const factory: Construction = { kind: 'factory', name: `create${depsName}` };
  const isPromoted = (node: ts.ParameterDeclaration) =>
    (ts.getModifiers(node) ?? []).length > 0 && !node.initializer;
  if (!hasInitializers && statements.length === 0 && parameters.every(isPromoted)) {
    return { kind: 'positional', names: parameters.map((node) => node.name.getText(file)) };
  }
  const [only] = parameters;
  const isBag = parameters.length === 1 && only && ts.isObjectBindingPattern(only.name);
  if (hasInitializers || !isBag) {
    return factory;
  }
  const bound = new Set(
    (only.name as ts.ObjectBindingPattern).elements
      .filter((element) => !element.initializer && !element.propertyName && !element.dotDotDotToken)
      .map((element) => element.name.getText(file)),
  );
  const assigned = statements.map((statement) => {
    const match = /^this\.(\w+) = (\w+);?$/.exec(statement.getText(file));
    return match && match[1] === match[2] && bound.has(match[1] ?? '') ? match[1] : undefined;
  });
  const isPlain = assigned.every(Boolean) && new Set(assigned).size === fields.length;
  return isPlain ? { kind: 'object' } : factory;
}

export function importedNames({ importClause }: ts.ImportDeclaration) {
  const bindings = importClause?.namedBindings;
  const named = bindings && ts.isNamedImports(bindings) ? bindings.elements : [];
  return [importClause, ...named].flatMap((item) => (item?.name ? [item.name.text] : []));
}

export function mirroredFieldRead(node: ts.Node) {
  if (
    !ts.isPropertyAccessExpression(node) ||
    node.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    ts.findAncestor(node, (parent) => ts.isArrowFunction(parent) || ts.isMethodDeclaration(parent))
  ) {
    return undefined;
  }
  const ctor = ts.findAncestor(node, ts.isConstructorDeclaration);
  const field = node.name.text;
  const isMirrored = ctor?.body?.statements.some(
    (statement) =>
      statement.end < node.pos &&
      new RegExp(`^this\\.${field} = ${field};?$`).test(statement.getText()),
  );
  return isMirrored ? field : undefined;
}

export function readsSelf(ctor: ts.ConstructorDeclaration | undefined, name: string) {
  let isLate = false;
  const visit = (node: ts.Node, isInsideCallback: boolean) => {
    const isAssignmentTarget =
      node.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isPropertyAccessExpression(node.parent) &&
      ts.isBinaryExpression(node.parent.parent) &&
      node.parent.parent.left === node.parent;
    const isRead = node.kind === ts.SyntaxKind.ThisKeyword && !isAssignmentTarget;
    if (isRead && mirroredFieldRead(node.parent) === undefined) {
      if (!isInsideCallback) {
        throw new Error(`${name}: the constructor reads this before it is built`);
      }
      isLate = true;
    }
    ts.forEachChild(node, (child) => visit(child, isInsideCallback || ts.isArrowFunction(node)));
  };
  if (ctor?.body) {
    visit(ctor.body, false);
  }
  return isLate;
}

function targetClass(project: Project, plan: ClassPlan) {
  const path = project.abs(plan.file);
  const file = project.source(path);
  const checker = project.program().getTypeChecker();
  const declaration = file.statements.find(
    (statement): statement is ts.ClassDeclaration =>
      ts.isClassDeclaration(statement) && statement.name?.text === plan.class,
  );
  const symbol = declaration?.name && checker.getSymbolAtLocation(declaration.name);
  if (!declaration || !symbol) {
    throw new Error(`${plan.file} has no class ${plan.class}`);
  }
  const isPortOnly =
    plan.port !== undefined &&
    declaration.heritageClauses?.every(
      (clause) => clause.token === ts.SyntaxKind.ImplementsKeyword,
    );
  if (declaration.heritageClauses && !isPortOnly) {
    throw new Error(
      `${plan.class} implements a port or extends a class: name its factory in port, or keep the class`,
    );
  }
  return { path, file, checker, declaration, symbol };
}

export function classShape(project: Project, plan: ClassPlan): Shape {
  const target = targetClass(project, plan);
  const { declaration, file } = target;
  const methods = new Map(
    membersOf(declaration, file).methods.map((node) => {
      const name = node.name.getText(file);
      return [name, { name, node }] as const;
    }),
  );
  return {
    ...target,
    methods,
    needsDeps: methodsNeedingDeps(methods),
    construction: constructionOf(declaration, file, plan.deps),
  };
}

export function nameCollisions({ declaration, file, methods }: Shape, plan: ClassPlan) {
  const taken = new Set([
    ...file.statements.flatMap(statementNames),
    ...file.statements.filter(ts.isImportDeclaration).flatMap(importedNames),
  ]);
  const constants = membersOf(declaration, file).constants.map((node) => node.name.getText(file));
  const wanted = [
    ...constants,
    ...[...methods.keys()].map((method) => plan.rename?.[method] ?? method),
  ];
  return [plan.deps, `create${plan.deps}`, ...(plan.port ? [plan.port] : []), ...wanted]
    .filter((name) => taken.has(name))
    .map((name) => `${plan.file} already declares "${name}", choose another name`);
}
