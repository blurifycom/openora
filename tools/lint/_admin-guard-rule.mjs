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
      return current;
    }
  }
  return null;
}

const WRAPPERS = new Set(['TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression']);

function blockOf(node) {
  let block = node.parent;
  while (block.type !== 'Program' && block.type !== 'BlockStatement') {
    block = block.parent;
  }
  return block;
}

function aliasAt(node, aliases) {
  if (node?.type !== 'Identifier') {
    return undefined;
  }
  for (let block = blockOf(node); block; block = block.parent && blockOf(block)) {
    const alias = aliases.find((item) => item.name === node.name && item.block === block);
    if (alias) {
      return alias;
    }
  }
  return undefined;
}

function procedureOf(node, aliases) {
  if (WRAPPERS.has(node?.type)) {
    return procedureOf(node.expression, aliases);
  }
  if (node?.type === 'MemberExpression') {
    const { contract, path, middlewares } = procedureOf(node.object, aliases);
    const segment = node.property.name ?? node.property.value ?? '?';
    return { contract, path: [...path, segment], middlewares };
  }
  const alias = aliasAt(node, aliases);
  if (alias) {
    const { init, segments } = alias;
    const others = aliases.filter((item) => item !== alias);
    const { contract, path, middlewares } = procedureOf(init, others);
    return { contract, path: [...path, ...segments], middlewares };
  }
  if (node?.type !== 'CallExpression') {
    return { contract: [], path: [], middlewares: [] };
  }
  if (node.callee.type !== 'MemberExpression') {
    const { contract, path } = procedureOf(node.arguments[0], aliases);
    return { contract: [...contract, ...path], path: [], middlewares: [] };
  }
  const procedure = procedureOf(node.callee.object, aliases);
  const [argument] = node.arguments;
  const middleware = aliasAt(argument, aliases)?.init ?? argument;
  const isRouteMiddleware =
    node.callee.property.name === 'use' &&
    (procedure.path.length > 0 || isRequireAdminCall(middleware));
  return isRouteMiddleware
    ? { ...procedure, middlewares: [...procedure.middlewares, middleware] }
    : procedure;
}

function aliasesOf(declarator) {
  const { id, init } = declarator;
  const block = blockOf(declarator);
  if (id.type === 'Identifier') {
    return [{ name: id.name, block, init, segments: [] }];
  }
  return id.type === 'ObjectPattern'
    ? id.properties
        .filter(({ value }) => value?.type === 'Identifier')
        .map(({ key, value }) => ({
          name: value.name,
          block,
          init,
          segments: [key.name ?? key.value],
        }))
    : [];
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

const IMPLEMENTERS = new Set(['implement', 'implementContract']);

const isContextAdmin = (node) => memberChainNames(node).join('.') === 'context.admin';

function handedOverAdminPath(call, aliases) {
  if (call.callee.type !== 'Identifier' || IMPLEMENTERS.has(call.callee.name)) {
    return undefined;
  }
  return call.arguments
    .filter((argument) => !isContextAdmin(argument))
    .map((argument) => procedureOf(argument, aliases).path)
    .find((path) => ADMIN_PROCEDURE_SEGMENT.test(path.at(-1) ?? ''));
}

const REMEDY =
  'Put `.use(requireAdmin(adminGuard, <resource>, <action>))` first on the procedure, or make ' +
  '`await adminGuard.assert(context, <resource>, <action>)` (or assertSuperAdmin) the first ' +
  'statement of the handler.';

function guardProblem({ contract, path, middlewares }, fn, callsGuard) {
  const procedure = path.join('.');
  if (isRequireAdminCall(middlewares[0])) {
    return null;
  }
  if (middlewares.some(isRequireAdminCall)) {
    return (
      `The ${procedure} route runs another middleware before requireAdmin, so code runs before ` +
      'the caller is authorized. '
    );
  }
  if (callsGuard) {
    return guardIsFirstStatement(fn)
      ? null
      : `The ${procedure} handler calls adminGuard but not as its first statement, so code runs ` +
          'before the caller is authorized. ';
  }
  return [...contract, ...path].some((segment) => ADMIN_PROCEDURE_SEGMENT.test(segment))
    ? `The admin ${procedure} handler does not call adminGuard, so nothing in it shows the ` +
        'caller is authorized. '
    : null;
}

export const adminGuardFirst = {
  create(context) {
    if (!isCoreRouterFile(filename(context))) {
      return {};
    }
    const aliases = [];
    const handlers = [];
    const calls = [];
    const guarded = new Set();
    return {
      VariableDeclarator(node) {
        aliases.push(...aliasesOf(node));
      },
      CallExpression(node) {
        const fn = node.arguments[0];
        if (FUNCTION_NODE_TYPES.has(fn?.type) && isHandlerCallWith(node, fn)) {
          handlers.push({ fn, chain: node.callee.object });
        }
        calls.push(node);
        if (isAdminGuardCall(node)) {
          guarded.add(enclosingHandler(node));
        }
      },
      'Program:exit'() {
        for (const node of calls) {
          const path = handedOverAdminPath(node, aliases)?.join('.');
          if (path) {
            reportUnlessBaselined(context, 'admin-guard-first', `${node.callee.name}(${path})`, {
              node,
              message: cite(
                `${node.callee.name} receives only the ${path} part of the contract, so its file ` +
                  'no longer shows that the routes are admin routes. Pass the whole implementer.',
                DOCS.moduleStructure,
              ),
            });
          }
        }
        for (const { fn, chain } of handlers) {
          const procedure = procedureOf(chain, aliases);
          const problem = guardProblem(procedure, fn, guarded.has(fn));
          if (problem) {
            reportUnlessBaselined(context, 'admin-guard-first', procedure.path.join('.'), {
              node: fn,
              message: cite(problem + REMEDY, DOCS.moduleStructure),
            });
          }
        }
      },
    };
  },
};
