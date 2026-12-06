const calledMethod = (node) =>
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed &&
  node.callee.property.type === 'Identifier'
    ? node.callee.property.name
    : undefined;

const isExpectCall = (node) =>
  (node.callee.type === 'Identifier' && node.callee.name === 'expect') ||
  (node.callee.type === 'MemberExpression' &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'expect');

const hasPathOption = (node) =>
  node.arguments.some(
    (argument) =>
      argument.type === 'ObjectExpression' &&
      argument.properties.some(
        (property) =>
          property.type === 'Property' &&
          property.key.type === 'Identifier' &&
          property.key.name === 'path',
      ),
  );

const DEFAULT_VALUE_TYPES = new Set(['Literal', 'ArrayExpression', 'ObjectExpression']);

const isDefaultValue = (node) =>
  DEFAULT_VALUE_TYPES.has(node.type) && typeof node.value !== 'boolean';

const isFallback = (node) =>
  node.type === 'LogicalExpression' &&
  (node.operator === '??' || (node.operator === '||' && isDefaultValue(node.right)));

const containsFallback = (node) => {
  if (!node || typeof node !== 'object') {
    return false;
  }
  if (isFallback(node)) {
    return true;
  }
  if (typeof node.type === 'string' && node.type.includes('Function')) {
    return false;
  }
  return Object.entries(node).some(
    ([key, value]) =>
      key !== 'parent' &&
      (Array.isArray(value) ? value.some(containsFallback) : containsFallback(value)),
  );
};

const callRule = (message, matches) => ({
  meta: { type: 'problem' },
  create(context) {
    return {
      CallExpression(node) {
        if (matches(node)) {
          context.report({ node, message });
        }
      },
    };
  },
});

const noWaitForTimeout = callRule(
  'No waitForTimeout. Wait for the state the user sees: a web-first assertion (toHaveText, toBeVisible) or a response. See docs/standards/testing.md.',
  (node) => calledMethod(node) === 'waitForTimeout',
);

const noUnassertedScreenshot = callRule(
  'No screenshot written to a path in a test: nothing asserts it. Use expect(page).toHaveScreenshot() or the visual-regression suite. See docs/standards/testing.md.',
  (node) => calledMethod(node) === 'screenshot' && hasPathOption(node),
);

const noFocusForKeyboard = callRule(
  'locator.focus() skips the Tab order it claims to test. Reach the control with keyboard.press("Tab"). See docs/standards/testing.md.',
  (node) => calledMethod(node) === 'focus' && node.arguments.length === 0,
);

const noFallbackInExpect = callRule(
  'No ?? or || fallback inside expect(): a missing value passes as the fallback. Assert the value exists, then assert on it. See docs/standards/testing.md.',
  (node) => isExpectCall(node) && node.arguments.some(containsFallback),
);

export default {
  meta: { name: 'openora-tests' },
  rules: {
    'no-wait-for-timeout': noWaitForTimeout,
    'no-unasserted-screenshot': noUnassertedScreenshot,
    'no-focus-for-keyboard': noFocusForKeyboard,
    'no-fallback-in-expect': noFallbackInExpect,
  },
};
