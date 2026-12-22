import ts from 'typescript';
import type { Edit } from '../project.js';

export type FunctionalRule = 'no-class' | 'no-let' | 'no-array-mutation';

export type Proposal = { rule: FunctionalRule; name: string; start: number; end: number } & (
  | { variants: Edit[][] }
  | { refusal: string }
);

export type Finder = (file: ts.SourceFile, checker: ts.TypeChecker) => Proposal[];

type Predicate = (node: ts.Node) => boolean;

export function someNode(root: ts.Node, matches: Predicate, isOpaque: Predicate = () => false) {
  const visit = (node: ts.Node): boolean =>
    matches(node) || (!isOpaque(node) && (ts.forEachChild(node, visit) ?? false));
  return visit(root);
}

export function everyNodeOf<T extends ts.Node>(
  root: ts.Node,
  matches: (node: ts.Node) => node is T,
): T[] {
  const below = root
    .getChildren()
    .flatMap((child) => (ts.isJSDoc(child) ? [] : everyNodeOf(child, matches)));
  return matches(root) ? [root, ...below] : below;
}

export const isNamed =
  (name: string) =>
  (node: ts.Node): node is ts.Identifier =>
    ts.isIdentifier(node) && node.text === name && !isMemberName(node);

function isMemberName(node: ts.Identifier) {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node)
  );
}

export const mentions = (root: ts.Node, name: string) => someNode(root, isNamed(name));

export const hasComment = (file: ts.SourceFile, start: number, end: number) =>
  /\/\*|\/\//.test(file.text.slice(start, end));

export function onlyStatement(statement: ts.Statement | undefined) {
  if (!statement || !ts.isBlock(statement)) {
    return statement;
  }
  return statement.statements.length === 1 ? statement.statements[0] : undefined;
}

export type SingleDeclaration = {
  statement: ts.VariableStatement;
  declaration: ts.VariableDeclaration & { name: ts.Identifier };
};

export function singleDeclaration(
  statement: ts.Statement | undefined,
  kind: ts.NodeFlags.Const | ts.NodeFlags.Let,
): SingleDeclaration | undefined {
  if (!statement || !ts.isVariableStatement(statement) || statement.modifiers) {
    return undefined;
  }
  const { declarations, flags } = statement.declarationList;
  const [declaration] = declarations;
  const isKind = (flags & ts.NodeFlags.BlockScoped) === kind;
  return isKind && declarations.length === 1 && declaration && ts.isIdentifier(declaration.name)
    ? { statement, declaration: declaration as SingleDeclaration['declaration'] }
    : undefined;
}

export const statementLists = (file: ts.SourceFile) =>
  everyNodeOf(
    file,
    (node): node is ts.SourceFile | ts.Block | ts.CaseClause | ts.DefaultClause | ts.ModuleBlock =>
      ts.isSourceFile(node) ||
      ts.isBlock(node) ||
      ts.isCaseOrDefaultClause(node) ||
      ts.isModuleBlock(node),
  ).map((node) => [...node.statements]);

export function firstMention(statements: readonly ts.Statement[], from: number, name: string) {
  return statements.slice(from).find((statement) => mentions(statement, name));
}

export function removeStatement(file: ts.SourceFile, statement: ts.Statement): Edit {
  return { start: statement.getFullStart(), end: statement.end, text: '' };
}
