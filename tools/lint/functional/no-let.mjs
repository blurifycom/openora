import { functionalRule } from './_functional-scope.mjs';

function boundNames(pattern) {
  switch (pattern?.type) {
    case 'Identifier':
      return [pattern.name];
    case 'ObjectPattern':
      return pattern.properties.flatMap((property) =>
        boundNames(property.type === 'RestElement' ? property : property.value),
      );
    case 'ArrayPattern':
      return pattern.elements.flatMap(boundNames);
    case 'AssignmentPattern':
      return boundNames(pattern.left);
    case 'RestElement':
      return boundNames(pattern.argument);
    default:
      return [];
  }
}

export const noLet = functionalRule('no-let', (context, report) => ({
  VariableDeclaration(node) {
    if (node.kind !== 'let' && node.kind !== 'var') {
      return;
    }
    const names = node.declarations.flatMap(({ id }) => boundNames(id)).join(',');
    report(
      node,
      names,
      `${node.kind} ${names} can be reassigned. Use const: map, filter or reduce for a loop, a ` +
        'function with early returns for a choice, foldAsync or walkPages from ' +
        '@openora/core/server for a loop that awaits, and createCell from @openora/core/contracts ' +
        'for state that has to live.',
    );
  },
}));
