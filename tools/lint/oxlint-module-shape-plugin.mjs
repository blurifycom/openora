import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cite, DOCS } from './_messages.mjs';
import { enclosingSymbol, reportUnlessBaselined } from './_baseline.mjs';

const ENGINE_ZONES = new Set(['contracts', 'server', 'react', 'scripts']);
const EXCLUDED_TOP_DIRS = new Set(['common', 'testing']);

const LAYER_DIRS = new Set([
  'schema',
  'contract',
  'service',
  'router',
  'adapters',
  'react',
  'drizzle',
  '__tests__',
  'seed',
  'moderation',
  'shared',
]);

const ROOT_ALLOWED_FILES = new Set([
  'index.ts',
  'plugin.ts',
  'migrate.ts',
  'drizzle.config.ts',
  'contracts.ts',
  'server.ts',
  'react.ts',
  'admin-reporting.ts',
  'admin-user-directory.ts',
  'sealed.ts',
  'assert.ts',
]);

const SERVICE_FILE_ALLOWLIST = new Set([
  'ports.ts',
  're-kyc-trigger.ts',
  'kyc-status-writer.ts',
  'rg-eval.ts',
  'tag-mappers.ts',
  'phone-country.ts',
]);

function filename(context) {
  return (context.filename ?? context.getFilename?.() ?? '').replace(/\\/g, '/');
}

function coreSrcSegments(file) {
  const m = file.match(/packages\/core\/src\/(.+)$/);
  return m ? m[1].split('/') : null;
}

const moduleFilePlacement = {
  create(context) {
    return {
      Program(node) {
        const segments = coreSrcSegments(filename(context));
        if (!segments || segments.length < 2) {
          return;
        }
        const [domain, ...rest] = segments;
        if (ENGINE_ZONES.has(domain) || EXCLUDED_TOP_DIRS.has(domain)) {
          return;
        }

        if (rest.length === 1) {
          if (!ROOT_ALLOWED_FILES.has(rest[0])) {
            context.report({
              node,
              message: cite(
                `${rest[0]} sits at the packages/core/src/${domain} root but isn't a ` +
                  'sanctioned root file (index.ts, plugin.ts, migrate.ts, drizzle.config.ts, ' +
                  'contracts.ts, server.ts, react.ts, or a surveyed feature file). Move it into ' +
                  'a canonical layer dir (schema/, contract/, service/, router/, ' +
                  'adapters/, react/, drizzle/, __tests__/, seed/).',
                DOCS.moduleStructure,
              ),
            });
          }
          return;
        }

        if (LAYER_DIRS.has(rest[0])) {
          return;
        }

        if (rest.length === 2) {
          if (!ROOT_ALLOWED_FILES.has(rest[1])) {
            context.report({
              node,
              message: cite(
                `${rest[1]} sits at the packages/core/src/${domain}/${rest[0]} module root but ` +
                  "isn't a sanctioned root file. Move it into a canonical layer dir (schema/, " +
                  'contract/, service/, router/, adapters/, react/, drizzle/, __tests__/).',
                DOCS.moduleStructure,
              ),
            });
          }
          return;
        }

        if (LAYER_DIRS.has(rest[1])) {
          return;
        }

        context.report({
          node,
          message: cite(
            `packages/core/src/${domain}/${rest[0]}/${rest[1]} is not a canonical layer dir ` +
              '(schema, contract, service, router, adapters, react, drizzle, __tests__, ' +
              'seed) and not a sanctioned root file. Place new files inside a canonical layer.',
            DOCS.moduleStructure,
          ),
        });
      },
    };
  },
};

const layerFileNaming = {
  create(context) {
    return {
      Program(node) {
        const segments = coreSrcSegments(filename(context));
        if (!segments || segments.length < 2) {
          return;
        }
        const [domain, ...rest] = segments;
        if (ENGINE_ZONES.has(domain) || EXCLUDED_TOP_DIRS.has(domain)) {
          return;
        }

        const layerIdx = LAYER_DIRS.has(rest[0])
          ? 0
          : rest.length >= 2 && LAYER_DIRS.has(rest[1])
            ? 1
            : -1;
        if (layerIdx === -1) {
          return;
        }
        const layer = rest[layerIdx];
        if (rest.length !== layerIdx + 2) {
          return;
        }
        const base = rest[layerIdx + 1];

        if (
          layer === 'service' &&
          !base.endsWith('.service.ts') &&
          !SERVICE_FILE_ALLOWLIST.has(base)
        ) {
          context.report({
            node,
            message: cite(
              `${base} is in service/ but doesn't end .service.ts - rename it (eg wallet.service.ts).`,
              DOCS.moduleStructure,
            ),
          });
        }
        if (layer === '__tests__' && !TEST_TIER_SUFFIXES.some((suffix) => base.endsWith(suffix))) {
          context.report({
            node,
            message: cite(
              `${base} is in __tests__/ but doesn't end ${TEST_TIER_SUFFIXES.join(', ')} - rename it to the tier it runs in.`,
              DOCS.testing,
            ),
          });
        }
      },
    };
  },
};

function resolveRelativeSegments(fileSegments, spec) {
  const stack = fileSegments.slice(0, -1);
  for (const part of spec.split('/')) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..') {
      if (stack.length === 0) {
        return null;
      }
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.length > 0 ? stack : null;
}

function moduleRootOf(segments) {
  const [domain, ...rest] = segments;
  if (!domain || ENGINE_ZONES.has(domain) || EXCLUDED_TOP_DIRS.has(domain)) {
    return null;
  }
  if (rest.length <= 1 || LAYER_DIRS.has(rest[0])) {
    return [domain];
  }
  return [domain, rest[0]];
}

function checkRelativeZoneEscape(context, segments, domain, mRoot, node, source) {
  if (!source || !source.startsWith('.')) {
    return;
  }
  const targetSegments = resolveRelativeSegments(segments, source);
  if (!targetSegments) {
    return;
  }
  const targetDomain = targetSegments[0];

  if (targetDomain !== domain) {
    if (EXCLUDED_TOP_DIRS.has(targetDomain)) {
      return;
    }
    context.report({
      node,
      message: cite(
        `'${source}' escapes packages/core/src/${domain} into ${targetDomain}. Import from the ` +
          `package's own public subpath (eg @openora/core/${targetDomain}) instead of a relative path.`,
        DOCS.moduleStructure,
      ),
    });
    return;
  }

  if (mRoot.length === 1) {
    return;
  }
  const tRoot = moduleRootOf(targetSegments) ?? [domain];
  if (tRoot.join('/') === mRoot.join('/')) {
    return;
  }

  const targetRest = targetSegments.slice(1);
  if (LAYER_DIRS.has(targetRest[0])) {
    return;
  }
  if (targetRest.length === 1 && targetRest[0].includes('.')) {
    return;
  }

  const targetSlice = `${domain}/${targetRest[0]}`;
  context.report({
    node,
    message: cite(
      `'${source}' escapes the packages/core/src/${mRoot.join('/')} module into the sibling ` +
        `slice packages/core/src/${targetSlice}. Import from that slice's public subpath ` +
        `(eg @openora/core/${domain}/schema/${targetRest[0]}) instead of a relative path.`,
      DOCS.moduleStructure,
    ),
  });
}

const noRelativeZoneEscape = {
  create(context) {
    const segments = coreSrcSegments(filename(context));
    if (!segments || segments.length < 2) {
      return {};
    }
    const [domain] = segments;
    if (EXCLUDED_TOP_DIRS.has(domain) || domain === 'scripts') {
      return {};
    }
    const mRoot = ENGINE_ZONES.has(domain) ? [domain] : moduleRootOf(segments);
    if (!mRoot) {
      return {};
    }
    const visit = (node) =>
      checkRelativeZoneEscape(context, segments, domain, mRoot, node, node.source?.value);
    return {
      ImportDeclaration: visit,
      ExportNamedDeclaration: visit,
      ExportAllDeclaration: visit,
    };
  },
};

function isPgEnumCall(node) {
  return node.callee?.type === 'Identifier' && node.callee.name === 'pgEnum';
}

const noInlinePgEnum = {
  create(context) {
    return {
      CallExpression(node) {
        if (!isPgEnumCall(node)) {
          return;
        }
        const valuesArg = node.arguments[1];
        if (valuesArg?.type === 'ArrayExpression') {
          context.report({
            node,
            message: cite(
              'derive pgEnum values from the canonical contract tuple - see wallet schema ' +
                '(packages/core/src/wallet/schema/index.ts) - not an inline array literal.',
              DOCS.types,
            ),
          });
        }
      },
    };
  },
};

function isContractOrSchemaZone(file) {
  return /\/(contract|contracts|schemas)\//.test(file);
}

function isContractSchemaSpecifier(spec) {
  return /(^|\/)(contract|contracts|schemas)(\/|$)/.test(spec);
}

function isZInferTypeName(typeName) {
  return (
    typeName?.type === 'TSQualifiedName' &&
    typeName.left?.type === 'Identifier' &&
    typeName.left.name === 'z' &&
    typeName.right?.type === 'Identifier' &&
    typeName.right.name === 'infer'
  );
}

const noReinferImportedSchema = {
  create(context) {
    if (isContractOrSchemaZone(filename(context))) {
      return {};
    }
    const importedFrom = new Map();
    return {
      ImportDeclaration(node) {
        const source = node.source?.value;
        if (typeof source !== 'string' || !isContractSchemaSpecifier(source)) {
          return;
        }
        for (const spec of node.specifiers ?? []) {
          if (spec.type === 'ImportSpecifier' || spec.type === 'ImportDefaultSpecifier') {
            importedFrom.set(spec.local.name, source);
          }
        }
      },
      TSTypeReference(node) {
        if (!isZInferTypeName(node.typeName)) {
          return;
        }
        const arg = node.typeArguments?.params?.[0];
        if (arg?.type !== 'TSTypeQuery' || arg.exprName?.type !== 'Identifier') {
          return;
        }
        const schemaName = arg.exprName.name;
        const source = importedFrom.get(schemaName);
        if (!source) {
          return;
        }
        context.report({
          node,
          message: cite(
            `z.infer<typeof ${schemaName}> re-infers a type already exported from '${source}'. ` +
              'Import the type from the owning contract instead of re-inferring it here ' +
              `(eg import type { ${schemaName.replace(/Schema$/, '')} } from '${source}').`,
            DOCS.types,
          ),
        });
      },
    };
  },
};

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

const noBareStringIdParam = {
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

const noUnboundedDbFanout = {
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

function isDrizzleSchemaFile(file) {
  const segments = coreSrcSegments(file);
  if (!segments || segments.includes('schemas')) {
    return false;
  }
  return segments.includes('schema') || segments.at(-1) === 'schema.ts';
}

function stringLiteralValue(node) {
  return node && typeof node.value === 'string' ? node.value : null;
}

function isIdentifierCallee(node, name) {
  return node.callee?.type === 'Identifier' && node.callee.name === name;
}

const noNaiveTimestamp = {
  create(context) {
    if (!isDrizzleSchemaFile(filename(context))) {
      return {};
    }
    return {
      CallExpression(node) {
        if (!isIdentifierCallee(node, 'timestamp')) {
          return;
        }
        const hasTz = node.arguments?.some(
          (arg) =>
            arg?.type === 'ObjectExpression' &&
            arg.properties?.some(
              (p) =>
                p.type === 'Property' &&
                p.key?.type === 'Identifier' &&
                p.key.name === 'withTimezone' &&
                p.value?.type === 'Literal' &&
                p.value.value === true,
            ),
        );
        if (!hasTz) {
          context.report({
            node,
            message: cite(
              'timestamp() without { withTimezone: true } stores a naive datetime and drops the ' +
                'zone. Every *At column is timestamptz - use timestamp({ withTimezone: true }).',
              DOCS.database,
            ),
          });
        }
      },
    };
  },
};

const FLOAT_COLUMN_BUILDERS = new Set(['real', 'doublePrecision', 'float']);

const noFloatMoney = {
  create(context) {
    if (!isDrizzleSchemaFile(filename(context))) {
      return {};
    }
    return {
      CallExpression(node) {
        if (node.callee?.type !== 'Identifier' || !FLOAT_COLUMN_BUILDERS.has(node.callee.name)) {
          return;
        }
        context.report({
          node,
          message: cite(
            `${node.callee.name}() is IEEE float - money must be exact decimal (ADR-0029). ` +
              'Use decimal({ precision: 18, scale: 2 }) with a currency column. For a genuine ' +
              'non-money float, oxlint-disable-next-line it.',
            DOCS.moneyRepresentation,
          ),
        });
      },
    };
  },
};

const DRIZZLE_NAME_DECLARERS = new Set([
  'pgTable',
  'pgEnum',
  'index',
  'uniqueIndex',
  'foreignKey',
  'primaryKey',
  'unique',
]);
const DRIZZLE_COLUMN_BUILDERS = new Set([
  'uuid',
  'text',
  'varchar',
  'char',
  'integer',
  'bigint',
  'smallint',
  'serial',
  'bigserial',
  'boolean',
  'timestamp',
  'date',
  'time',
  'interval',
  'decimal',
  'numeric',
  'real',
  'doublePrecision',
  'json',
  'jsonb',
  'inet',
]);

function isSnakeCase(value) {
  return /^[a-z][a-z0-9_]*$/.test(value);
}

const drizzleSnakeCase = {
  create(context) {
    if (!isDrizzleSchemaFile(filename(context))) {
      return {};
    }
    return {
      CallExpression(node) {
        if (node.callee?.type !== 'Identifier') {
          return;
        }
        const name = node.callee.name;
        const literal = stringLiteralValue(node.arguments?.[0]);
        const isDeclarer = DRIZZLE_NAME_DECLARERS.has(name);
        if (!isDeclarer && !DRIZZLE_COLUMN_BUILDERS.has(name)) {
          return;
        }
        if (literal === null || isSnakeCase(literal)) {
          return;
        }
        context.report({
          node,
          message: cite(
            `'${literal}' is not snake_case. Drizzle SQL identifiers (${
              isDeclarer ? 'table/enum/index names' : 'columns'
            }) are snake_case - ${
              isDeclarer
                ? 'name it in snake_case'
                : "drop the explicit name and let casing:'snake_case' derive it from the key"
            }.`,
            DOCS.database,
          ),
        });
      },
    };
  },
};

function rootIdentifierName(node) {
  let current = node;
  while (current) {
    if (current.type === 'Identifier') {
      return current.name;
    }
    if (current.type === 'CallExpression') {
      current = current.callee;
    } else if (current.type === 'MemberExpression') {
      current = current.object;
    } else {
      return null;
    }
  }
  return null;
}

const noRawZUuid = {
  create(context) {
    const file = filename(context);
    if (!coreSrcSegments(file) || file.endsWith('contracts/schemas/common.ts')) {
      return {};
    }
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee?.type !== 'MemberExpression' ||
          callee.property?.type !== 'Identifier' ||
          callee.property.name !== 'uuid' ||
          rootIdentifierName(callee.object) !== 'z'
        ) {
          return;
        }
        context.report({
          node,
          message: cite(
            'Use UuidSchema (@openora/core/contracts) instead of z.uuid()/z.string().uuid() - ' +
              'a single source of truth for the uuid shape across contracts.',
            DOCS.types,
          ),
        });
      },
    };
  },
};

const noInlineZEnumOutsideContract = {
  create(context) {
    const file = filename(context);
    if (!coreSrcSegments(file) || isContractOrSchemaZone(file)) {
      return {};
    }
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee?.type !== 'MemberExpression' ||
          callee.object?.type !== 'Identifier' ||
          callee.object.name !== 'z' ||
          callee.property?.type !== 'Identifier' ||
          callee.property.name !== 'enum' ||
          node.arguments?.[0]?.type !== 'ArrayExpression'
        ) {
          return;
        }
        context.report({
          node,
          message: cite(
            'Inline z.enum([...]) duplicates a value set. Define the enum triple (values tuple + ' +
              'z.enum(tuple) + inferred type) on the contract surface and import it - single source ' +
              'of truth for enums.',
            DOCS.types,
          ),
        });
      },
    };
  },
};

const REAL_INFRA_FACTORIES = new Set(['createTestDb', 'createTestRedis']);
const TEST_TIER_SUFFIXES = ['.unit.test.ts', '.int.test.ts', '.e2e.test.ts'];

const intTestFileNaming = {
  create(context) {
    const file = filename(context);
    if (!file.endsWith('.unit.test.ts')) {
      return {};
    }
    return {
      ImportDeclaration(node) {
        const usesRealInfra = node.specifiers.some(
          (s) => s.imported && REAL_INFRA_FACTORIES.has(s.imported.name),
        );
        if (!usesRealInfra) {
          return;
        }
        context.report({
          node,
          message: cite(
            `${file.split('/').pop()} imports ${[...REAL_INFRA_FACTORIES].join('/')} but is not ` +
              'named *.int.test.ts - rename it so it runs in test:integration, not test:unit.',
            DOCS.testing,
          ),
        });
      },
    };
  },
};

const FUNCTION_NODE_TYPES = new Set([
  'FunctionExpression',
  'ArrowFunctionExpression',
  'FunctionDeclaration',
]);

function isTestFile(file) {
  return /\.(test|spec)\.ts$/.test(file) || file.includes('/__tests__/');
}

const ADMIN_GUARD_METHODS = new Set(['assert', 'assertSuperAdmin']);

function isAdminGuardCall(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression' &&
    node.callee.object?.type === 'Identifier' &&
    node.callee.object.name === 'adminGuard' &&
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
  const procedure = memberChainNames(node.callee.object).slice(1);
  return procedure.some((segment) => ADMIN_PROCEDURE_SEGMENT.test(segment))
    ? { fn, procedure: procedure.join('.') }
    : null;
}

const adminGuardFirst = {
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
                'Make `await adminGuard.assert(context, <resource>, <action>)` (or assertSuperAdmin) ' +
                'the first statement of the handler.',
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
        const procedure = memberChainNames(handler.call.callee.object).slice(1).join('.');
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

const STATE_EVENT_DOMAINS = new Set([
  'wallet',
  'compliance',
  'pam',
  'sportsbook',
  'promo',
  'casino',
]);
const EVENTS_FILE = fileURLToPath(
  new URL('../../packages/core/src/contracts/schemas/events.ts', import.meta.url),
);

export function readInformationalTopics(source) {
  const block = source.match(/export const INFORMATIONAL_EVENT_TOPICS = \[([\s\S]*?)\] as const/);
  if (!block) {
    throw new Error(`INFORMATIONAL_EVENT_TOPICS not found in ${EVENTS_FILE}`);
  }
  return new Set([...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
}

let informationalTopics;

function informationalTopicSet() {
  informationalTopics ??= readInformationalTopics(readFileSync(EVENTS_FILE, 'utf8'));
  return informationalTopics;
}

function isStateEventServiceFile(file) {
  const segments = coreSrcSegments(file);
  return (
    segments !== null &&
    STATE_EVENT_DOMAINS.has(segments[0]) &&
    segments.includes('service') &&
    !segments.includes('__tests__') &&
    !isTestFile(file)
  );
}

function staticStringValue(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis.map((q) => q.value.cooked).join('');
  }
  return null;
}

const noBareEmitOfStateEvent = {
  create(context) {
    if (!isStateEventServiceFile(filename(context))) {
      return {};
    }
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee?.type !== 'MemberExpression' ||
          callee.property?.type !== 'Identifier' ||
          callee.property.name !== 'emit' ||
          node.arguments?.length !== 2
        ) {
          return;
        }
        const topic = staticStringValue(node.arguments[0]);
        if (topic !== null && informationalTopicSet().has(topic)) {
          return;
        }
        const shown = topic ?? '<dynamic topic>';
        reportUnlessBaselined(
          context,
          'no-bare-emit-of-state-event',
          `${enclosingSymbol(node)}:${shown}`,
          {
            node,
            message: cite(
              `.emit('${shown}') publishes a state change outside the transaction that made it, ` +
                'so a crash between commit and emit loses the event and its audit row. Use ' +
                'emitInTransaction(tx, ...) inside that transaction. Only a topic listed in ' +
                'INFORMATIONAL_EVENT_TOPICS (packages/core/src/contracts/schemas/events.ts) may ' +
                'use a bare emit.',
              DOCS.audit,
            ),
          },
        );
      },
    };
  },
};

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

const noErrorSubclass = {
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

const ADAPTER_MEMBER = /(Adapter|Provider)$/;
const ADAPTER_IDENTIFIER = /Adapter$/;

function adapterCallTarget(call) {
  if (call?.type !== 'CallExpression' || call.callee?.type !== 'MemberExpression') {
    return null;
  }
  const receiver = call.callee.object;
  const method = call.callee.property?.name ?? '?';
  if (
    receiver?.type === 'MemberExpression' &&
    receiver.object?.type === 'ThisExpression' &&
    receiver.property?.type === 'Identifier' &&
    ADAPTER_MEMBER.test(receiver.property.name)
  ) {
    return `this.${receiver.property.name}.${method}`;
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

const noAdapterCallInTx = {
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

const noSleepInTests = {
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

function builderChain(node) {
  const methods = [];
  let current = node;
  while (current?.type === 'CallExpression' && current.callee.type === 'MemberExpression') {
    methods.push(current.callee.property?.name);
    current = current.callee.object;
  }
  return { methods, root: current };
}

function rootIdentifier(node) {
  let current = node;
  while (current?.type === 'CallExpression' || current?.type === 'MemberExpression') {
    current = current.type === 'CallExpression' ? current.callee : current.object;
  }
  return current?.type === 'Identifier' ? current.name : undefined;
}

const calledMethod = (node) =>
  node?.type === 'CallExpression' && node.callee.type === 'MemberExpression'
    ? node.callee.property?.name
    : undefined;

const routerMiddlewareOnce = {
  create(context) {
    const middlewareOf = new Map();
    const reported = new Set();
    const report = (node) => {
      if (reported.has(node)) {
        return;
      }
      reported.add(node);
      context.report({
        node,
        message: cite(
          `${rootIdentifier(node)} already carries its middleware into its handlers, and ` +
            '.router() applies it again, so it runs twice per request. Build the handlers from ' +
            'the plain implement() builder and call .router() on a second one: ' +
            'const guarded = os.use(middleware); return guarded.router({ ... }).',
          DOCS.moduleStructure,
        ),
      });
    };
    return {
      ImportDeclaration(node) {
        if (node.source.value !== '@orpc/server') {
          return;
        }
        for (const { imported, local } of node.specifiers) {
          if (imported?.name === 'os') {
            middlewareOf.set(local.name, new Set());
          }
        }
      },
      VariableDeclarator(node) {
        const { methods, root } = builderChain(node.init);
        const fromImplement =
          root?.type === 'CallExpression' && isIdentifierCallee(root, 'implement');
        const inherited = middlewareOf.get(root?.name);
        if (node.id?.type !== 'Identifier' || !(fromImplement || inherited)) {
          return;
        }
        const own = methods.includes('use') ? [node] : [];
        middlewareOf.set(node.id.name, new Set([...(inherited ?? []), ...own]));
      },
      CallExpression(node) {
        if (calledMethod(node) !== 'handler') {
          return;
        }
        const applied = middlewareOf.get(rootIdentifier(node));
        if (!applied?.size) {
          return;
        }
        for (let parent = node.parent; parent; parent = parent.parent) {
          const routed =
            calledMethod(parent) === 'router' && middlewareOf.get(rootIdentifier(parent));
          if (routed && [...routed].some((middleware) => applied.has(middleware))) {
            report(parent);
          }
        }
      },
    };
  },
};

export default {
  meta: { name: 'oss-module-shape' },
  rules: {
    'module-file-placement': moduleFilePlacement,
    'layer-file-naming': layerFileNaming,
    'int-test-file-naming': intTestFileNaming,
    'no-inline-pg-enum': noInlinePgEnum,
    'no-relative-zone-escape': noRelativeZoneEscape,
    'no-reinfer-imported-schema': noReinferImportedSchema,
    'no-bare-string-id-param': noBareStringIdParam,
    'no-unbounded-db-fanout': noUnboundedDbFanout,
    'no-naive-timestamp': noNaiveTimestamp,
    'no-float-money': noFloatMoney,
    'drizzle-snake-case': drizzleSnakeCase,
    'no-raw-z-uuid': noRawZUuid,
    'no-inline-z-enum-outside-contract': noInlineZEnumOutsideContract,
    'admin-guard-first': adminGuardFirst,
    'no-bare-emit-of-state-event': noBareEmitOfStateEvent,
    'no-error-subclass': noErrorSubclass,
    'no-adapter-call-in-tx': noAdapterCallInTx,
    'no-sleep-in-tests': noSleepInTests,
    'router-middleware-once': routerMiddlewareOnce,
  },
};
