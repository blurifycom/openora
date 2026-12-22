import { cite, DOCS } from '../_messages.mjs';
import { coreSrcSegments, ENGINE_ZONES, EXCLUDED_TOP_DIRS, filename } from '../_layout.mjs';

function isServiceOrRouterFile(file) {
  const segments = coreSrcSegments(file);
  if (!segments) {
    return false;
  }
  const [domain, ...rest] = segments;
  if (ENGINE_ZONES.has(domain) || EXCLUDED_TOP_DIRS.has(domain)) {
    return false;
  }
  return rest.includes('service') || rest.includes('router');
}

const EXTERNAL_ID_PARAM_NAMES = new Set(['referenceId']);

function isBareStringType(typeAnnotation) {
  return typeAnnotation?.type === 'TSStringKeyword';
}

function reportBareStringId(context, name, node) {
  context.report({
    node,
    message: cite(
      `'${name}' is a bare string id param. Type it through the owning contract/schema type ` +
        `(eg X['id']) or the shared Uuid type (@openora/core/contracts) - never a bare string.`,
      DOCS.types,
    ),
  });
}

function checkIdParam(context, name, typeAnnotation, node) {
  if (!name.endsWith('Id') || EXTERNAL_ID_PARAM_NAMES.has(name)) {
    return;
  }
  if (isBareStringType(typeAnnotation)) {
    reportBareStringId(context, name, node);
  }
}

function checkParams(context, params) {
  for (const param of params) {
    const paramType = param.typeAnnotation?.typeAnnotation;
    if (param.type === 'Identifier') {
      checkIdParam(context, param.name, paramType, param);
    }
    if (paramType?.type !== 'TSTypeLiteral') {
      continue;
    }
    for (const member of paramType.members) {
      if (member.type !== 'TSPropertySignature' || member.key?.type !== 'Identifier') {
        continue;
      }
      checkIdParam(context, member.key.name, member.typeAnnotation?.typeAnnotation, member);
    }
  }
}

export const noBareStringIdParam = {
  create(context) {
    if (!isServiceOrRouterFile(filename(context))) {
      return {};
    }
    const visit = (node) => checkParams(context, node.params);
    return {
      FunctionDeclaration: visit,
      FunctionExpression: visit,
      ArrowFunctionExpression: visit,
    };
  },
};

function isPromiseAllCallee(callee) {
  return (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'Promise' &&
    callee.property?.type === 'Identifier' &&
    (callee.property.name === 'all' || callee.property.name === 'allSettled')
  );
}

function isUnboundedMapCall(node) {
  if (node?.type !== 'CallExpression' || node.callee?.type !== 'MemberExpression') {
    return false;
  }
  const { property, object } = node.callee;
  if (property?.type !== 'Identifier' || (property.name !== 'map' && property.name !== 'flatMap')) {
    return false;
  }
  return object?.type !== 'ArrayExpression';
}

export const noUnboundedDbFanout = {
  create(context) {
    if (!isServiceOrRouterFile(filename(context))) {
      return {};
    }
    return {
      CallExpression(node) {
        if (!isPromiseAllCallee(node.callee) || !isUnboundedMapCall(node.arguments?.[0])) {
          return;
        }
        context.report({
          node,
          message: cite(
            'Promise.all over a mapped query result fans out one DB connection per row and ' +
              'exhausts the pool at scale. Use mapConcurrent(items, limit, fn) from ' +
              '@openora/core/server, or oxlint-disable-next-line it if the collection ' +
              'is provably bounded (eg a fixed worker set).',
            DOCS.database,
          ),
        });
      },
    };
  },
};
