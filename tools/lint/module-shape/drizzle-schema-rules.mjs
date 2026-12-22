import { cite, DOCS } from '../_messages.mjs';
import { coreSrcSegments, filename } from '../_layout.mjs';

function isPgEnumCall(node) {
  return node.callee?.type === 'Identifier' && node.callee.name === 'pgEnum';
}

export const noInlinePgEnum = {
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

export const noNaiveTimestamp = {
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

export const noFloatMoney = {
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

export const drizzleSnakeCase = {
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
