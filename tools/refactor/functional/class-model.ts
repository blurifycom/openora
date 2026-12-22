import ts from 'typescript';
import {
  DEPS,
  type Method,
  fieldsOf,
  importedNames,
  membersOf,
  methodsNeedingDeps,
} from '../class-shape.js';
import { type Project, statementNames } from '../project.js';
import { everyNodeOf, someNode } from './proposal.js';

export type Renames = Readonly<Record<string, string>>;

export type ClassModel = {
  project: Project;
  file: ts.SourceFile;
  checker: ts.TypeChecker;
  declaration: ts.ClassDeclaration;
  name: string;
  factory: string;
  depsType: string;
  methods: Map<string, Method>;
  needsDeps: Set<string>;
  ctor?: ts.ConstructorDeclaration;
  fields: ReturnType<typeof fieldsOf>;
  functionOf: (method: string) => string;
};

const REFUSAL = 'Refusal';

export const refusal = (reason?: string) => Object.assign(new Error(reason), { name: REFUSAL });

export const isRefusal = (error: unknown): error is Error =>
  error instanceof Error && error.name === REFUSAL;

export const isThis = (node: ts.Node): node is ts.ThisExpression =>
  node.kind === ts.SyntaxKind.ThisKeyword;

export const isPromoted = (node: ts.ParameterDeclaration) =>
  (ts.getModifiers(node) ?? []).length > 0;

const hasKind = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((item) => item.kind === kind);

export const isPublic = (node: ts.Node) =>
  !hasKind(node, ts.SyntaxKind.PrivateKeyword) && !hasKind(node, ts.SyntaxKind.ProtectedKeyword);

const RESERVED =
  /^(?:delete|new|in|do|if|for|try|void|with|enum|case|this|throw|import|export|default|function|return|switch|typeof|while|yield|await)$/;

function shapeProblem(declaration: ts.ClassDeclaration, file: ts.SourceFile) {
  const { members } = declaration;
  const isExtending = declaration.heritageClauses?.some(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
  );
  const bodies = members.filter(ts.isMethodDeclaration);
  const isMarked = (kind: ts.SyntaxKind) => members.some((member) => hasKind(member, kind));
  const reasons: [boolean, string][] = [
    [isExtending === true, 'it extends a class'],
    [declaration.typeParameters !== undefined, 'it is generic'],
    [hasKind(declaration, ts.SyntaxKind.DefaultKeyword), 'it is a default export'],
    [hasKind(declaration, ts.SyntaxKind.AbstractKeyword), 'it is abstract'],
    [(ts.getDecorators(declaration) ?? []).length > 0, 'it has decorators'],
    [isMarked(ts.SyntaxKind.StaticKeyword), 'it has static members'],
    [bodies.some((member) => !member.body), 'it has overloads'],
    [
      members.some((member) => member.name && ts.isPrivateIdentifier(member.name)),
      '#private member',
    ],
    [
      members.some((member) => member.name && ts.isComputedPropertyName(member.name)),
      'computed name',
    ],
    [/\/\*\*|^\s*\/\//m.test(declaration.getFullText(file)), 'a comment would be lost'],
    [file.fileName.endsWith('.tsx'), 'it lives in a tsx file'],
  ];
  return reasons.find(([isTrue]) => isTrue)?.[1];
}

function thisProblem(node: ts.Node, model: Pick<ClassModel, 'methods' | 'fields'>) {
  const { parent } = node;
  if (!ts.isPropertyAccessExpression(parent)) {
    return 'it hands itself over as a value';
  }
  const owner = ts.findAncestor(
    node,
    (item) => ts.isFunctionLike(item) && !ts.isArrowFunction(item) && !ts.isTypeNode(item),
  );
  if (owner && !ts.isClassLike(owner.parent)) {
    return 'a nested function has its own this';
  }
  const member = parent.name.text;
  const outer = parent.parent;
  if (model.methods.has(member)) {
    const method = model.methods.get(member)?.node;
    const isCall =
      ts.isCallExpression(outer) &&
      outer.expression === parent &&
      !outer.questionDotToken &&
      !parent.questionDotToken;
    return isCall || (method && ts.isGetAccessorDeclaration(method))
      ? undefined
      : `method ${member} is passed as a value`;
  }
  if (!model.fields.some((field) => field.name === member)) {
    return `unknown member ${member}`;
  }
  return isWritten(parent) && !ts.findAncestor(node, ts.isConstructorDeclaration)
    ? `field ${member} changes after construction, move it to createCell first`
    : undefined;
}

function isWritten(node: ts.Expression) {
  const { parent } = node;
  const isAssigned =
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  const isStepped =
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken);
  return isAssigned || isStepped || ts.isDeleteExpression(parent);
}

function nameProblem(model: ClassModel) {
  const { checker, declaration, file, functionOf, methods, name } = model;
  const taken = new Set([
    ...file.statements.flatMap(statementNames).filter((item) => item !== name),
    ...file.statements.filter(ts.isImportDeclaration).flatMap(importedNames),
  ]);
  const functions = [...methods.keys()].map(functionOf);
  const clash = [model.factory, model.depsType, ...functions].find((item) => taken.has(item));
  if (clash) {
    return `"${clash}" is already declared in the file, pass --rename for it`;
  }
  const reserved = functions.filter((item) => RESERVED.test(item));
  if (reserved.length > 0) {
    return `reserved word, pass --rename for ${reserved.join(', ')}`;
  }
  const hidden = everyNodeOf(declaration, isThis).filter((node) => {
    const member = ts.isPropertyAccessExpression(node.parent) ? node.parent.name.text : '';
    const target = methods.has(member) ? functionOf(member) : DEPS;
    const isInCtor = ts.findAncestor(node, ts.isConstructorDeclaration) !== undefined;
    return !isInCtor && isLocal(checker.resolveName(target, node, ts.SymbolFlags.Value, true));
  });
  if (hidden.length > 0) {
    const names = new Set(hidden.map((node) => node.parent.getText(file)));
    return `a local name hides ${[...names].join(', ')}, pass --rename or rename the local`;
  }
  const names = new Set(functions);
  const captured = everyNodeOf(file, ts.isIdentifier).find(
    (node) =>
      names.has(node.text) &&
      !isMemberPosition(node) &&
      isAmbient(checker.resolveName(node.text, node, ts.SymbolFlags.Value, false)),
  );
  return captured && `"${captured.text}" is also a global the file uses, pass --rename for it`;
}

const isLocal = (symbol: ts.Symbol | undefined) =>
  symbol?.declarations?.some((item) => !item.getSourceFile().isDeclarationFile) ?? false;

const isAmbient = (symbol: ts.Symbol | undefined) =>
  symbol?.declarations?.every((item) => item.getSourceFile().isDeclarationFile) ?? false;

function isMemberPosition(node: ts.Identifier) {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    ((ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isPropertySignature(parent)) &&
      parent.name === node) ||
    ts.isTypeNode(parent)
  );
}

function firstThisProblem(model: ClassModel) {
  const nodes = everyNodeOf(model.declaration, isThis);
  return nodes.map((node) => thisProblem(node, model)).find(Boolean);
}

export function classModel(
  project: Project,
  declaration: ts.ClassDeclaration,
  renames: Renames,
): ClassModel {
  const file = declaration.getSourceFile();
  const checker = project.program().getTypeChecker();
  const name = declaration.name?.text;
  const shape = name ? shapeProblem(declaration, file) : 'it has no name';
  if (!name || shape) {
    throw refusal(shape);
  }
  const { ctor, methods: nodes } = membersOf(declaration, file);
  const methods = new Map(
    nodes.map((node) => {
      const method = node.name.getText(file);
      return [method, { name: method, node }] as const;
    }),
  );
  const declared = new Set(file.statements.flatMap(statementNames));
  const model: ClassModel = {
    project,
    file,
    checker,
    declaration,
    name,
    factory: renames[name] ?? `create${name}`,
    depsType: declared.has(`${name}Deps`) ? `${name}Context` : `${name}Deps`,
    methods,
    needsDeps: methodsNeedingDeps(methods),
    ctor,
    fields: fieldsOf(declaration, file, checker),
    functionOf: (method) => renames[method] ?? method,
  };
  const problem = firstThisProblem(model) ?? nameProblem(model);
  if (problem) {
    throw refusal(problem);
  }
  const usesArguments = someNode(
    declaration,
    (node) => ts.isIdentifier(node) && node.text === 'arguments' && !isMemberPosition(node),
  );
  if (usesArguments) {
    throw refusal('it reads arguments');
  }
  return model;
}
