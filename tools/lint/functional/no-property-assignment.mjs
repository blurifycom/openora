import { definitionOf, functionalRule, unwrap, writtenName } from './_functional-scope.mjs';

const REF_HOOK = /(?:^|\.)(?:useRef|createRef)$/;
const FRESH_TARGETS = new Set([
  'ObjectExpression',
  'NewExpression',
  'ArrowFunctionExpression',
  'FunctionExpression',
]);

function isOwnField(node) {
  if (unwrap(node.object).type !== 'ThisExpression') {
    return false;
  }
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'PropertyDefinition' || current.type === 'StaticBlock') {
      return true;
    }
    if (current.type === 'FunctionDeclaration') {
      return false;
    }
    if (current.type === 'FunctionExpression') {
      return current.parent.type === 'MethodDefinition';
    }
  }
  return false;
}

function isReactRef(context, { object, property }) {
  const target = unwrap(object);
  if (property.name !== 'current' || target.type !== 'Identifier') {
    return false;
  }
  const init = unwrap(definitionOf(context, target)?.node.init);
  return init?.type === 'CallExpression' && REF_HOOK.test(writtenName(init.callee));
}

function writtenMembers(pattern) {
  const target = unwrap(pattern);
  switch (target?.type) {
    case 'MemberExpression':
      return [target];
    case 'ObjectPattern':
      return target.properties.flatMap((property) =>
        writtenMembers(property.type === 'RestElement' ? property : property.value),
      );
    case 'ArrayPattern':
      return target.elements.flatMap(writtenMembers);
    case 'AssignmentPattern':
      return writtenMembers(target.left);
    case 'RestElement':
      return writtenMembers(target.argument);
    default:
      return [];
  }
}

export const noPropertyAssignment = functionalRule('no-property-assignment', (context, report) => {
  const flag = (node, name, how) =>
    report(
      node,
      name,
      `${how} changes an object that other code may hold. Build a new one: { ...before, field } ` +
        'for a change, a rest pattern to leave a field out, Object.fromEntries for computed keys, ' +
        'reduce for a running total, foldAsync from @openora/core/server when each step awaits, and ' +
        'createCell from @openora/core/contracts for state that has to live.',
    );
  const flagWrites = (node, target) => {
    for (const member of writtenMembers(target)) {
      if (!isOwnField(member) && !isReactRef(context, member)) {
        flag(node, writtenName(member), `The write to ${writtenName(member)}`);
      }
    }
  };
  return {
    AssignmentExpression: (node) => flagWrites(node, node.left),
    UpdateExpression: (node) => flagWrites(node, node.argument),
    ForOfStatement: (node) => flagWrites(node, node.left),
    ForInStatement: (node) => flagWrites(node, node.left),
    UnaryExpression(node) {
      const target = unwrap(node.argument);
      if (node.operator === 'delete' && target.type === 'MemberExpression') {
        flag(node, writtenName(target), `delete ${writtenName(target)}`);
      }
    },
    CallExpression(node) {
      const target = unwrap(node.arguments[0]);
      if (writtenName(node.callee) === 'Object.assign' && !FRESH_TARGETS.has(target?.type)) {
        flag(node, writtenName(target), `Object.assign to ${writtenName(target)}`);
      }
    },
  };
});
