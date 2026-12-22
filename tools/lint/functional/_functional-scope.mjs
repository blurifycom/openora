import { enclosingSymbol, reportUnlessBaselined } from '../_baseline.mjs';
import { coreSrcSegments, filename } from '../_layout.mjs';
import { cite, DOCS } from '../_messages.mjs';
import { isCoreSource } from '../_split-rules.mjs';

const CELL_FILE = 'contracts/cell.ts';
const EXEMPT_DIRS = new Set(['testing', 'scripts', 'migrations', 'drizzle']);

export function isInScope(file) {
  if (!isCoreSource(file) || /\.(?:test|spec)\.tsx$/.test(file)) {
    return false;
  }
  const segments = coreSrcSegments(file);
  return (
    segments.join('/') !== CELL_FILE && !segments.slice(0, -1).some((dir) => EXEMPT_DIRS.has(dir))
  );
}

export function functionalRule(rule, visitors) {
  return {
    create(context) {
      if (!isInScope(filename(context))) {
        return {};
      }
      const seen = new Map();
      return visitors(context, (node, name, message) => {
        const symbol = `${enclosingSymbol(node)}:${name}`;
        const ordinal = (seen.get(symbol) ?? 0) + 1;
        seen.set(symbol, ordinal);
        reportUnlessBaselined(context, rule, ordinal === 1 ? symbol : `${symbol}#${ordinal}`, {
          node,
          message: cite(message, DOCS.functions),
        });
      });
    },
  };
}

const WRAPPERS = new Set([
  'ChainExpression',
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
]);

export function unwrap(node) {
  return WRAPPERS.has(node?.type) ? unwrap(node.expression) : node;
}

export function definitionOf(context, identifier) {
  for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) {
      return variable.defs[0] ?? null;
    }
  }
  return null;
}

export function writtenName(node) {
  const target = unwrap(node);
  if (target?.type === 'Identifier' || target?.type === 'PrivateIdentifier') {
    return target.name;
  }
  if (target?.type === 'ThisExpression') {
    return 'this';
  }
  if (target?.type === 'MemberExpression') {
    const property = target.computed ? '[]' : writtenName(target.property);
    return `${writtenName(target.object)}.${property}`;
  }
  return 'expression';
}
