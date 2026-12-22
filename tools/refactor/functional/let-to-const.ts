import ts from 'typescript';
import type { Edit } from '../project.js';
import {
  type Finder,
  type Proposal,
  type SingleDeclaration,
  everyNodeOf,
  firstMention,
  hasComment,
  isNamed,
  onlyStatement,
  removeStatement,
  singleDeclaration,
  someNode,
  statementLists,
} from './proposal.js';

const CONSTANT_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.TrueKeyword,
]);

const isConstantValue = (node: ts.Expression) =>
  CONSTANT_KINDS.has(node.kind) || (ts.isIdentifier(node) && node.text === 'undefined');

function assignedValue(branch: ts.Statement | undefined, name: string) {
  const statement = onlyStatement(branch);
  const assignment =
    statement && ts.isExpressionStatement(statement) ? statement.expression : undefined;
  const isAssignment =
    assignment &&
    ts.isBinaryExpression(assignment) &&
    assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(assignment.left) &&
    assignment.left.text === name;
  return isAssignment ? assignment.right : undefined;
}

function isWrite(node: ts.Identifier) {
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
  const isPattern =
    ts.isArrayLiteralExpression(parent) ||
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isForOfStatement(parent) ||
    ts.isForInStatement(parent);
  return isAssigned || isStepped || isPattern;
}

const isTernary = (node: ts.Node) => ts.isConditionalExpression(node);

function refusalOf(
  file: ts.SourceFile,
  seed: SingleDeclaration,
  branch: ts.IfStatement,
  rest: readonly ts.Statement[],
  parts: readonly ts.Expression[],
) {
  const { initializer, name } = seed.declaration;
  const isReadEarly = parts.some((part) => everyNodeOf(part, isNamed(name.text)).length > 0);
  const isWrittenLater = rest.some((item) => everyNodeOf(item, isNamed(name.text)).some(isWrite));
  const reasons: [boolean, string][] = [
    [isWrittenLater, 'it is assigned again later'],
    [isReadEarly, 'the branches read it'],
    [parts.some((part) => someNode(part, isTernary)), 'the ternary would be nested'],
    [
      initializer !== undefined && !branch.elseStatement && !isConstantValue(initializer),
      'its first value is computed before the condition',
    ],
    [hasComment(file, branch.getStart(file), branch.end), 'a comment would be lost'],
    [
      hasComment(file, seed.statement.getStart(file), seed.statement.end),
      'a comment would be lost',
    ],
  ];
  return reasons.find(([isTrue]) => isTrue)?.[1];
}

const wrapped = (node: ts.Expression) =>
  ts.isArrowFunction(node) || ts.isYieldExpression(node) ? `(${node.getText()})` : node.getText();

function proposalFor(file: ts.SourceFile, statements: ts.Statement[], index: number): Proposal[] {
  const seed = singleDeclaration(statements[index], ts.NodeFlags.Let);
  if (!seed) {
    return [];
  }
  const { initializer, name, type } = seed.declaration;
  const branch = firstMention(statements, index + 1, name.text);
  if (!branch || !ts.isIfStatement(branch)) {
    return [];
  }
  const whenTrue = assignedValue(branch.thenStatement, name.text);
  const whenFalse = branch.elseStatement
    ? assignedValue(branch.elseStatement, name.text)
    : initializer;
  const start = branch.getStart(file);
  const at = { rule: 'no-let' as const, name: name.text, start, end: branch.end };
  if (!whenTrue || !whenFalse) {
    return [{ ...at, refusal: 'a branch does more than assign it once' }];
  }
  const rest = statements.slice(statements.indexOf(branch) + 1);
  const parts = [branch.expression, whenTrue, whenFalse];
  const isUselessSeed = initializer && branch.elseStatement && !isConstantValue(initializer);
  const refusal = isUselessSeed
    ? 'its first value is computed and dropped'
    : refusalOf(file, seed, branch, rest, parts);
  if (refusal) {
    return [{ ...at, refusal }];
  }
  const annotation = type ? `: ${type.getText(file)}` : '';
  const value = `${wrapped(branch.expression)} ? ${wrapped(whenTrue)} : ${wrapped(whenFalse)}`;
  const edits: Edit[] = [
    removeStatement(file, seed.statement),
    { start, end: branch.end, text: `const ${name.text}${annotation} = ${value};` },
  ];
  return [{ ...at, variants: [edits] }];
}

export const letsToConsts: Finder = (file) =>
  statementLists(file).flatMap((statements) =>
    statements.flatMap((_, index) => proposalFor(file, statements, index)),
  );
