import ts from 'typescript';
import type { Edit } from '../project.js';
import {
  type Finder,
  type Proposal,
  firstMention,
  everyNodeOf,
  hasComment,
  isNamed,
  mentions,
  removeStatement,
  singleDeclaration,
  someNode,
  statementLists,
} from './proposal.js';

type Push = { values: ts.Expression[] };
type Loop = {
  consts: ts.Statement[];
  condition?: ts.Expression;
  branch: ts.Statement[];
  push: Push;
};

const MUTATORS: ReadonlySet<string> = new Set([
  'add',
  'clear',
  'copyWithin',
  'delete',
  'fill',
  'pop',
  'push',
  'reverse',
  'set',
  'shift',
  'sort',
  'splice',
  'unshift',
]);
const COLLECTIONS: ReadonlySet<string> = new Set([
  'Map',
  'MapIterator',
  'ReadonlyMap',
  'ReadonlySet',
  'Set',
  'SetIterator',
]);

const isLeap = (node: ts.Node) =>
  ts.isAwaitExpression(node) ||
  ts.isYieldExpression(node) ||
  ts.isBreakOrContinueStatement(node) ||
  ts.isReturnStatement(node) ||
  (ts.isForOfStatement(node) && node.awaitModifier !== undefined);

function pushOnto(statement: ts.Statement | undefined, name: string): Push | undefined {
  if (!statement || !ts.isExpressionStatement(statement)) {
    return undefined;
  }
  const call = statement.expression;
  const isPush =
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === 'push' &&
    ts.isIdentifier(call.expression.expression) &&
    call.expression.expression.text === name;
  return isPush && call.arguments.length > 0 ? { values: [...call.arguments] } : undefined;
}

const isConst = (statement: ts.Statement) =>
  ts.isVariableStatement(statement) &&
  (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;

const listOf = (statement: ts.Statement) =>
  ts.isBlock(statement) ? [...statement.statements] : [statement];

function readLoop(body: ts.Statement, name: string): Loop | undefined {
  const statements = listOf(body);
  const consts = statements.slice(0, -1);
  const last = statements.at(-1);
  if (!last || !consts.every(isConst)) {
    return undefined;
  }
  const push = pushOnto(last, name);
  if (push) {
    return { consts, branch: [], push };
  }
  if (!ts.isIfStatement(last) || last.elseStatement) {
    return undefined;
  }
  const branch = listOf(last.thenStatement);
  const inner = pushOnto(branch.at(-1), name);
  return inner && branch.slice(0, -1).every(isConst)
    ? { consts, condition: last.expression, branch: branch.slice(0, -1), push: inner }
    : undefined;
}

function sourceText(items: ts.Expression, checker: ts.TypeChecker) {
  const type = checker.getTypeAtLocation(items);
  const text = items.getText();
  const isList = (item: ts.Type) => checker.isArrayType(item) || checker.isTupleType(item);
  if (isList(type) || (type.isUnion() && type.types.every(isList))) {
    return ts.isLeftHandSideExpression(items) ? text : `(${text})`;
  }
  const isKnown =
    COLLECTIONS.has(type.symbol?.name ?? '') || (type.flags & ts.TypeFlags.StringLike) !== 0;
  return isKnown ? `[...${text}]` : undefined;
}

function isChangedInside(items: ts.Expression, body: ts.Statement) {
  const text = collectionText(items);
  const [root] = everyNodeOf(items, ts.isIdentifier);
  const isWalked = (node: ts.Node): node is ts.Node =>
    node.getText() === text || (root !== undefined && isNamed(root.text)(node));
  return everyNodeOf(body, isWalked).some((node) => {
    const chain = chainFrom(node);
    const { parent } = chain;
    const isCallOnIt = ts.isCallExpression(parent) && parent.expression === chain;
    const isMutated =
      isCallOnIt && ts.isPropertyAccessExpression(chain) && MUTATORS.has(chain.name.text);
    const isHandedOver = !isCallOnIt && chain.getText() === text;
    const isWritten =
      ts.isBinaryExpression(parent) &&
      parent.left === chain &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    return isMutated || isHandedOver || isWritten;
  });
}

function collectionText(items: ts.Expression) {
  const isView =
    ts.isCallExpression(items) &&
    items.arguments.length === 0 &&
    ts.isPropertyAccessExpression(items.expression);
  return isView && ts.isPropertyAccessExpression(items.expression)
    ? items.expression.expression.getText()
    : items.getText();
}

function chainFrom(node: ts.Node): ts.Node {
  const { parent } = node;
  const isLink =
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === node;
  return isLink ? chainFrom(parent) : node;
}

function listText({ values }: Push, checker: ts.TypeChecker) {
  const [only] = values;
  if (values.length === 1 && only && ts.isSpreadElement(only)) {
    const type = checker.getTypeAtLocation(only.expression);
    return checker.isArrayType(type) ? only.expression.getText() : `[${only.getText()}]`;
  }
  return `[${values.map((value) => value.getText()).join(', ')}]`;
}

const arrow = (parameter: string, head: readonly ts.Statement[], result: string) => {
  if (head.length === 0) {
    return `(${parameter}) => ${result.startsWith('{') ? `(${result})` : result}`;
  }
  const lines = head.map((statement) => statement.getText());
  return `(${parameter}) => {\n${lines.join('\n')}\nreturn ${result};\n}`;
};

function calls(loop: Loop, parameter: string, checker: ts.TypeChecker) {
  const { branch, condition, consts, push } = loop;
  const [only] = push.values;
  const list = listText(push, checker);
  if (!condition) {
    const isMap = push.values.length === 1 && only && !ts.isSpreadElement(only);
    return isMap
      ? [`map(${arrow(parameter, consts, only.getText())})`]
      : [`flatMap(${arrow(parameter, consts, list)})`];
  }
  const test = condition.getText();
  if (branch.length > 0) {
    const lines = [...consts.map((item) => item.getText()), `if (!(${test})) {\nreturn [];\n}`];
    const rest = branch.map((item) => item.getText());
    return [`flatMap((${parameter}) => {\n${[...lines, ...rest].join('\n')}\nreturn ${list};\n})`];
  }
  const guarded = ts.isConditionalExpression(condition) ? `(${test})` : test;
  const flat = `flatMap(${arrow(parameter, consts, `${guarded} ? ${list} : []`)})`;
  const isFilter =
    push.values.length === 1 && only && ts.isIdentifier(only) && only.text === parameter;
  return isFilter ? [`filter(${arrow(parameter, consts, test)})`, flat] : [flat];
}

function refusalOf(loop: ts.ForOfStatement, name: string, file: ts.SourceFile, start: number) {
  const { expression, initializer, statement } = loop;
  const isConstLoop =
    ts.isVariableDeclarationList(initializer) &&
    (initializer.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  const pushes = everyNodeOf(statement, isNamed(name));
  const reasons: [boolean, string][] = [
    [loop.awaitModifier !== undefined, 'for await'],
    [someNode(statement, isLeap, ts.isFunctionLike), 'await, yield, return, break or continue'],
    [mentions(expression, name) || pushes.length !== 1, `the body uses ${name} more than once`],
    [!isConstLoop, 'the loop variable is not a const'],
    [isChangedInside(expression, statement), 'the body may change what it walks'],
    [/^(?:new )?Array\(/.test(expression.getText()), 'the array may have holes'],
    [hasComment(file, start, loop.end), 'a comment would be lost'],
  ];
  return reasons.find(([isTrue]) => isTrue)?.[1];
}

function proposalFor(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  statements: ts.Statement[],
  index: number,
): Proposal[] {
  const seed = singleDeclaration(statements[index], ts.NodeFlags.Const);
  const isEmpty =
    seed?.declaration.initializer &&
    ts.isArrayLiteralExpression(seed.declaration.initializer) &&
    seed.declaration.initializer.elements.length === 0;
  if (!seed || !isEmpty) {
    return [];
  }
  const name = seed.declaration.name.text;
  const loop = firstMention(statements, index + 1, name);
  if (!loop || !ts.isForOfStatement(loop)) {
    return [];
  }
  const at = {
    rule: 'no-array-mutation' as const,
    name,
    start: loop.getStart(file),
    end: loop.end,
  };
  const isAdjacent = statements[index + 1] === loop;
  const refusal = refusalOf(
    loop,
    name,
    file,
    isAdjacent ? seed.statement.getStart(file) : at.start,
  );
  if (refusal) {
    return [{ ...at, refusal }];
  }
  const shape = readLoop(loop.statement, name);
  const items = sourceText(loop.expression, checker);
  if (!shape || !items) {
    return [{ ...at, refusal: shape ? 'not a known collection' : 'more than consts and one push' }];
  }
  const [variable] = (loop.initializer as ts.VariableDeclarationList).declarations;
  const type = seed.declaration.type ? `: ${seed.declaration.type.getText(file)}` : '';
  const variants = calls(shape, variable?.name.getText(file) ?? '', checker).map((call): Edit[] => [
    removeStatement(file, seed.statement),
    { start: at.start, end: at.end, text: `const ${name}${type} = ${items}.${call};` },
  ]);
  return [{ ...at, variants }];
}

export const loopsToArrays: Finder = (file, checker) =>
  statementLists(file).flatMap((statements) =>
    statements.flatMap((_, index) => proposalFor(file, checker, statements, index)),
  );
