import { cite, DOCS } from '../_messages.mjs';
import { reportUnlessBaselined } from '../_baseline.mjs';
import { filename } from '../_layout.mjs';

const ERROR_SUBCLASS_ALLOWLIST = new Set([
  'DebitRefused',
  'ReversalRefused',
  'LedgerRefusal',
  'WalletLevelReplay',
  'ScopeChangedDuringLockError',
  'CopyError',
  'HashVersionError',
]);

function isErrorSubclass(node) {
  return node.superClass?.type === 'Identifier' && node.superClass.name === 'Error';
}

export const noErrorSubclass = {
  create(context) {
    if (filename(context).includes('packages/core/src/server/kernel/')) {
      return {};
    }
    const visit = (node) => {
      const name = node.id?.name ?? 'anonymous';
      if (!isErrorSubclass(node) || ERROR_SUBCLASS_ALLOWLIST.has(name)) {
        return;
      }
      reportUnlessBaselined(context, 'no-error-subclass', name, {
        node,
        message: cite(
          `class ${name} extends Error bypasses the shared error factories, so routers cannot ` +
            'map it and clients get no typed code. Build it with createDomainError or a ' +
            'make*Error factory from @openora/core/server instead.',
          DOCS.errors,
        ),
      });
    };
    return { ClassDeclaration: visit, ClassExpression: visit };
  },
};
