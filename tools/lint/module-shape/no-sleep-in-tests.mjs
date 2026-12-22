import { cite, DOCS } from '../_messages.mjs';
import { enclosingSymbol, reportUnlessBaselined } from '../_baseline.mjs';
import { FUNCTION_NODE_TYPES, filename } from '../_layout.mjs';

function isFixedSleepPromise(node) {
  if (node.callee?.type !== 'Identifier' || node.callee.name !== 'Promise') {
    return false;
  }
  const executor = node.arguments?.[0];
  const resolveParam = executor?.params?.[0];
  if (!FUNCTION_NODE_TYPES.has(executor?.type) || resolveParam?.type !== 'Identifier') {
    return false;
  }
  const body =
    executor.body?.type === 'BlockStatement' && executor.body.body.length === 1
      ? executor.body.body[0].expression
      : executor.body;
  return (
    body?.type === 'CallExpression' &&
    body.callee?.type === 'Identifier' &&
    body.callee.name === 'setTimeout' &&
    body.arguments?.[0]?.type === 'Identifier' &&
    body.arguments[0].name === resolveParam.name
  );
}

const TIMER_PROMISE_MODULES = new Set(['node:timers/promises', 'timers/promises']);

const SLEEP_FIX =
  'A fixed sleep is a race against the code under test: it flakes on a slow runner and ' +
  'wastes time on a fast one. Poll the condition with eventually() from @openora/testing, ' +
  'or await the promise or event that signals completion.';

export const noSleepInTests = {
  create(context) {
    if (!filename(context).endsWith('.test.ts')) {
      return {};
    }
    const reportSleep = (node) =>
      reportUnlessBaselined(context, 'no-sleep-in-tests', enclosingSymbol(node), {
        node,
        message: cite(SLEEP_FIX, DOCS.testing),
      });
    return {
      NewExpression(node) {
        if (isFixedSleepPromise(node)) {
          reportSleep(node);
        }
      },
      ImportDeclaration(node) {
        if (
          TIMER_PROMISE_MODULES.has(node.source?.value) &&
          node.specifiers?.some((s) => s.imported?.name === 'setTimeout')
        ) {
          reportSleep(node);
        }
      },
    };
  },
};
