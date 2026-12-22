import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LINT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(LINT_DIR, '..', '..');
export const BASELINE_FILE = resolve(LINT_DIR, 'lint-baseline-rules.json');
const LIST_KEYS_ENV = 'OPENORA_LINT_LIST_BASELINE_KEYS';
export const BASELINE_FILE_ENV = 'OPENORA_LINT_BASELINE_FILE';

const loaded = new Map();

function baselineEntries() {
  const file = process.env[BASELINE_FILE_ENV] ?? BASELINE_FILE;
  if (!loaded.has(file)) {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    loaded.set(file, new Map(Object.entries(parsed).map(([rule, keys]) => [rule, new Set(keys)])));
  }
  return loaded.get(file);
}

function repoPath(file) {
  const normalized = file.replace(/\\/g, '/');
  const rel = relative(REPO_ROOT, normalized).replace(/\\/g, '/');
  if (!rel.startsWith('..')) {
    return rel;
  }
  const anchored = normalized.match(/(?:^|\/)((?:packages|apps|tools)\/.+)$/);
  return anchored ? anchored[1] : normalized;
}

function baselineKey(file, symbol) {
  return `${repoPath(file)}:${symbol}`;
}

function baselineKeyTag(rule, key) {
  return `[baseline-key ${rule} ${key}]`;
}

const KEY_TAG = /\[baseline-key (\S+) (.+)\]$/;

export function currentViolations(cwd = REPO_ROOT) {
  let output;
  try {
    output = execFileSync(resolve(REPO_ROOT, 'node_modules/.bin/oxlint'), ['-f', 'json', '.'], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, [LIST_KEYS_ENV]: '1' },
    });
  } catch (error) {
    output = error.stdout;
  }
  const violations = new Map();
  for (const diagnostic of JSON.parse(output).diagnostics) {
    const match = diagnostic.message.match(KEY_TAG);
    if (match) {
      violations.set(match[1], (violations.get(match[1]) ?? new Set()).add(match[2]));
    }
  }
  return violations;
}

export function reportUnlessBaselined(context, rule, symbol, descriptor) {
  const key = baselineKey(context.filename ?? context.getFilename?.() ?? '', symbol);
  if (process.env[LIST_KEYS_ENV] === '1') {
    context.report({
      ...descriptor,
      message: `${descriptor.message} ${baselineKeyTag(rule, key)}`,
    });
    return;
  }
  if (baselineEntries().get(rule)?.has(key)) {
    return;
  }
  context.report(descriptor);
}

const TEST_CALLEES = new Set(['it', 'test', 'describe']);

function staticString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis.map((q) => q.value.cooked).join('');
  }
  return null;
}

function testCallTitle(node) {
  let callee = node.callee;
  while (callee?.type === 'MemberExpression' || callee?.type === 'CallExpression') {
    callee = callee.type === 'CallExpression' ? callee.callee : callee.object;
  }
  if (callee?.type !== 'Identifier' || !TEST_CALLEES.has(callee.name)) {
    return null;
  }
  return staticString(node.arguments?.[0]);
}

function propertyName(key) {
  if (key?.type === 'Identifier' || key?.type === 'PrivateIdentifier') {
    return key.name;
  }
  return staticString(key);
}

const FUNCTION_TYPES = new Set(['FunctionExpression', 'ArrowFunctionExpression']);

function className(node) {
  const classNode = node.parent?.parent;
  return classNode?.id?.name ?? 'anonymous';
}

export function enclosingSymbol(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'MethodDefinition' || current.type === 'PropertyDefinition') {
      return `${className(current)}.${propertyName(current.key)}`;
    }
    if (current.type === 'FunctionDeclaration' && current.id) {
      return current.id.name;
    }
    if (
      current.type === 'VariableDeclarator' &&
      current.id?.type === 'Identifier' &&
      FUNCTION_TYPES.has(current.init?.type)
    ) {
      return current.id.name;
    }
    if (current.type === 'CallExpression') {
      const title = testCallTitle(current);
      if (title !== null) {
        return title;
      }
    }
  }
  return 'module';
}
