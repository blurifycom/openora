import { isErrorClass } from '../_split-rules.mjs';
import { functionalRule } from './_functional-scope.mjs';

export const noClass = functionalRule('no-class', (context, report) => {
  const check = (node) => {
    if (isErrorClass(node)) {
      return;
    }
    const name = node.id?.name ?? 'anonymous';
    report(
      node,
      name,
      `${name} is a class. Export create${name}(deps) that returns an object of functions and keep ` +
        'the logic in plain functions of (deps, input). State that has to live goes in createCell ' +
        'from @openora/core/contracts.',
    );
  };
  return { ClassDeclaration: check, ClassExpression: check };
});
