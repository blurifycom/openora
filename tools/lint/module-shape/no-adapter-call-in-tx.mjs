import { cite, DOCS } from '../_messages.mjs';
import { enclosingSymbol, reportUnlessBaselined } from '../_baseline.mjs';
import { coreSrcSegments, filename, isTestFile } from '../_layout.mjs';

const ADAPTER_MEMBER = /(Adapter|Provider)$/;

const ADAPTER_IDENTIFIER = /Adapter$/;

function adapterOwner(node) {
  if (node?.type === 'ThisExpression') {
    return 'this';
  }
  return node?.type === 'Identifier' && node.name === 'deps' ? 'deps' : null;
}

function adapterCallTarget(call) {
  if (call?.type !== 'CallExpression' || call.callee?.type !== 'MemberExpression') {
    return null;
  }
  const receiver = call.callee.object;
  const method = call.callee.property?.name ?? '?';
  const owner = receiver?.type === 'MemberExpression' ? adapterOwner(receiver.object) : null;
  if (
    owner &&
    receiver.property?.type === 'Identifier' &&
    ADAPTER_MEMBER.test(receiver.property.name)
  ) {
    return `${owner}.${receiver.property.name}.${method}`;
  }
  if (receiver?.type === 'Identifier' && ADAPTER_IDENTIFIER.test(receiver.name)) {
    return `${receiver.name}.${method}`;
  }
  return null;
}

function isTransactionCall(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression' &&
    node.callee.property?.type === 'Identifier' &&
    node.callee.property.name === 'transaction'
  );
}

function insideTransactionCallback(node) {
  let child = node;
  for (let current = node.parent; current; current = current.parent) {
    if (isTransactionCall(current) && current.arguments.includes(child)) {
      return true;
    }
    child = current;
  }
  return false;
}

export const noAdapterCallInTx = {
  create(context) {
    const file = filename(context);
    if (!coreSrcSegments(file) || isTestFile(file)) {
      return {};
    }
    return {
      AwaitExpression(node) {
        const target = adapterCallTarget(node.argument);
        if (!target || !insideTransactionCallback(node)) {
          return;
        }
        reportUnlessBaselined(
          context,
          'no-adapter-call-in-tx',
          `${enclosingSymbol(node)}:${target}`,
          {
            node,
            message: cite(
              `await ${target}(...) calls a vendor inside a database transaction, holding its ` +
                'locks and connection for the length of a network call. Commit a pending row in ' +
                'a short transaction, call the adapter outside it, then record the result in a ' +
                'second transaction guarded by the row state.',
              DOCS.database,
            ),
          },
        );
      },
    };
  },
};
