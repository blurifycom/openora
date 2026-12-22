import ts from 'typescript';
import type { Edit } from '../project.js';
import { type Finder, type Proposal, everyNodeOf } from './proposal.js';

const COPYING: ReadonlyMap<string, string> = new Map([
  ['sort', 'toSorted'],
  ['reverse', 'toReversed'],
]);
const FRESH_METHODS: ReadonlySet<string> = new Set([
  'concat',
  'filter',
  'flatMap',
  'map',
  'slice',
  'split',
  'toReversed',
  'toSorted',
]);
const FRESH_STATICS: ReadonlySet<string> = new Set([
  'Array.from',
  'Object.entries',
  'Object.keys',
  'Object.values',
]);

function isFresh(node: ts.Expression) {
  if (ts.isArrayLiteralExpression(node)) {
    return true;
  }
  const isMethodCall = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression);
  return (
    isMethodCall &&
    ts.isPropertyAccessExpression(node.expression) &&
    (FRESH_METHODS.has(node.expression.name.text) ||
      FRESH_STATICS.has(node.expression.getText().replace(/\s+/g, '')))
  );
}

function copiedList(node: ts.Expression, checker: ts.TypeChecker) {
  const [only] = ts.isArrayLiteralExpression(node) ? node.elements : [];
  const isCopy =
    ts.isArrayLiteralExpression(node) &&
    node.elements.length === 1 &&
    only &&
    ts.isSpreadElement(only) &&
    ts.isLeftHandSideExpression(only.expression) &&
    checker.isArrayType(checker.getTypeAtLocation(only.expression));
  return isCopy ? only.expression : undefined;
}

function proposalFor(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): Proposal[] {
  const access = call.expression;
  const copying = ts.isPropertyAccessExpression(access) && COPYING.get(access.name.text);
  if (!copying || !ts.isPropertyAccessExpression(access) || !isFresh(access.expression)) {
    return [];
  }
  const { expression, name } = access;
  if (!checker.isArrayType(checker.getTypeAtLocation(expression))) {
    return [];
  }
  const rename: Edit = { start: name.getStart(file), end: name.end, text: copying };
  const list = copiedList(expression, checker);
  const unwrap: Edit[] = list
    ? [
        { start: expression.getStart(file), end: list.getStart(file), text: '' },
        { start: list.end, end: expression.end, text: '' },
      ]
    : [];
  return [
    {
      rule: 'no-array-mutation',
      name: name.text,
      start: name.getStart(file),
      end: name.end,
      variants: [[...unwrap, rename], [rename]],
    },
  ];
}

export const sortsToCopies: Finder = (file, checker) =>
  everyNodeOf(file, ts.isCallExpression).flatMap((call) => proposalFor(file, checker, call));
