import { definitionOf, functionalRule, unwrap, writtenName } from './_functional-scope.mjs';

const GROW =
  'Build the list with map, filter, flatMap or a spread, or with foldAsync from ' +
  '@openora/core/server when each step awaits';
const REPLACEMENT = {
  push: GROW,
  unshift: GROW,
  splice: 'Use toSpliced or slice, which return a new list',
  pop: 'Read the last item with at(-1) and take the rest with slice(0, -1)',
  shift: 'Read the first item with at(0) and take the rest with slice(1)',
  sort: 'Use toSorted, which returns a new list',
  reverse: 'Use toReversed, which returns a new list',
  fill: 'Use Array.from({ length }, () => value)',
  copyWithin: 'Use slice and a spread',
};

const HANDLE_NAME =
  /(?:^|[a-z.])(?:stream|readable|writable|duplex|transform|router|navigation|history|redis|db|tx|sql|canvas)$/i;
const HANDLE_FACTORY = /^(?:use[A-Z]|create\w*(?:Stream|Router|Client)$)/;

function typeVerdict(annotation) {
  switch (annotation?.type) {
    case 'TSArrayType':
    case 'TSTupleType':
      return 'array';
    case 'TSTypeOperator':
      return typeVerdict(annotation.typeAnnotation);
    case 'TSTypeReference': {
      const name = writtenName(annotation.typeName);
      return /^(?:Readonly)?Array$/.test(name) ? 'array' : HANDLE_NAME.test(name) ? 'handle' : null;
    }
    default:
      return null;
  }
}

function initVerdict(init) {
  const value = unwrap(init);
  if (value?.type === 'ArrayExpression') {
    return 'array';
  }
  if (value?.type === 'NewExpression') {
    return writtenName(value.callee) === 'Array' ? 'array' : 'handle';
  }
  if (value?.type === 'CallExpression' && HANDLE_FACTORY.test(writtenName(value.callee))) {
    return 'handle';
  }
  return null;
}

function isHandle(context, receiver) {
  const target = unwrap(receiver);
  if (target.type === 'ThisExpression' || target.type === 'Super') {
    return true;
  }
  if (target.type === 'Identifier') {
    const definition = definitionOf(context, target);
    const declared = definition?.type === 'Parameter' ? definition.name : definition?.node.id;
    const verdict =
      typeVerdict(declared?.typeAnnotation?.typeAnnotation) ?? initVerdict(definition?.node.init);
    return verdict === null ? HANDLE_NAME.test(target.name) : verdict === 'handle';
  }
  return target.type === 'MemberExpression' && HANDLE_NAME.test(writtenName(target));
}

export const noArrayMutation = functionalRule('no-array-mutation', (context, report) => ({
  CallExpression(node) {
    const callee = unwrap(node.callee);
    if (callee?.type !== 'MemberExpression' || callee.computed) {
      return;
    }
    const method = callee.property.name;
    if (!Object.hasOwn(REPLACEMENT, method) || isHandle(context, callee.object)) {
      return;
    }
    report(
      node,
      writtenName(callee),
      `${writtenName(callee)}() changes a list in place. ${REPLACEMENT[method]}.`,
    );
  },
}));
