import { reportUnlessBaselined } from './_baseline.mjs';
import { FUNCTION_NODE_TYPES, filename, isTestFile } from './_layout.mjs';
import { cite, DOCS } from './_messages.mjs';

const ADMIN_GUARD_METHODS = new Set(['assert', 'assertSuperAdmin']);

function isAdminGuardCall(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression' &&
    memberChainNames(node.callee.object).at(-1) === 'adminGuard' &&
    node.callee.property?.type === 'Identifier' &&
    ADMIN_GUARD_METHODS.has(node.callee.property.name)
  );
}

function isHandlerCallWith(call, fn) {
  return (
    call?.type === 'CallExpression' &&
    call.arguments?.[0] === fn &&
    call.callee?.type === 'MemberExpression' &&
    call.callee.property?.type === 'Identifier' &&
    call.callee.property.name === 'handler'
  );
}

function enclosingHandler(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (FUNCTION_NODE_TYPES.has(current.type) && isHandlerCallWith(current.parent, current)) {
      return { fn: current, call: current.parent };
    }
  }
  return null;
}

function procedureOf(node) {
  const middlewares = [];
  let current = node;
  while (current?.type === 'CallExpression' && current.callee.property?.name === 'use') {
    middlewares.unshift(current.arguments[0]);
    current = current.callee.object;
  }
  return { path: memberChainNames(current).slice(1), middlewares };
}

function isRequireAdminCall(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee.name === 'requireAdmin' &&
    node.arguments.length === 3
  );
}

function memberChainNames(node) {
  const names = [];
  let current = node;
  while (current?.type === 'MemberExpression') {
    names.unshift(current.property?.name ?? '?');
    current = current.object;
  }
  if (current?.type === 'Identifier') {
    names.unshift(current.name);
  }
  return names;
}

function firstAwaitedExpression(statement) {
  if (statement?.type === 'ExpressionStatement') {
    return statement.expression;
  }
  if (statement?.type === 'VariableDeclaration' && statement.declarations.length === 1) {
    return statement.declarations[0].init;
  }
  return null;
}

function guardIsFirstStatement(fn) {
  if (fn.body?.type !== 'BlockStatement') {
    return false;
  }
  const expression = firstAwaitedExpression(fn.body.body[0]);
  return expression?.type === 'AwaitExpression' && isAdminGuardCall(expression.argument);
}

function isCoreRouterFile(file) {
  return /packages\/core\/src\/.+\/router\//.test(file) && !isTestFile(file);
}

const ADMIN_PROCEDURE_SEGMENT = /^(?:admin|backoffice)/i;

function adminProcedureHandler(node) {
  const fn = node.arguments?.[0];
  if (!FUNCTION_NODE_TYPES.has(fn?.type) || !isHandlerCallWith(node, fn)) {
    return null;
  }
  const { path, middlewares } = procedureOf(node.callee.object);
  const isAdmin = path.some((segment) => ADMIN_PROCEDURE_SEGMENT.test(segment));
  return isAdmin && !isRequireAdminCall(middlewares[0]) ? { fn, procedure: path.join('.') } : null;
}

export const adminGuardFirst = {
  create(context) {
    if (!isCoreRouterFile(filename(context))) {
      return {};
    }
    const checked = new Set();
    const adminHandlers = [];
    return {
      'Program:exit'() {
        for (const { fn, procedure } of adminHandlers) {
          if (checked.has(fn)) {
            continue;
          }
          reportUnlessBaselined(context, 'admin-guard-first', procedure, {
            node: fn,
            message: cite(
              `The admin ${procedure} handler does not call adminGuard, so nothing in it shows the caller is authorized. ` +
                'Put `.use(requireAdmin(adminGuard, <resource>, <action>))` first on the procedure, or ' +
                'make `await adminGuard.assertSuperAdmin(context)` the first statement of the handler.',
              DOCS.moduleStructure,
            ),
          });
        }
      },
      CallExpression(node) {
        const admin = adminProcedureHandler(node);
        if (admin) {
          adminHandlers.push(admin);
        }
        if (!isAdminGuardCall(node)) {
          return;
        }
        const handler = enclosingHandler(node);
        if (!handler || checked.has(handler.fn)) {
          return;
        }
        checked.add(handler.fn);
        if (guardIsFirstStatement(handler.fn)) {
          return;
        }
        const procedure = procedureOf(handler.call.callee.object).path.join('.');
        reportUnlessBaselined(context, 'admin-guard-first', procedure, {
          node: handler.fn,
          message: cite(
            `The ${procedure} handler calls adminGuard but not as its first statement, so code ` +
              'runs before the caller is authorized. Make `await adminGuard.assert(context, ' +
              '<resource>, <action>)` (or assertSuperAdmin) the first statement of the handler.',
            DOCS.moduleStructure,
          ),
        });
      },
    };
  },
};
