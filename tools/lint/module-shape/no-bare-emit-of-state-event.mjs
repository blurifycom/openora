import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cite, DOCS } from '../_messages.mjs';
import { enclosingSymbol, reportUnlessBaselined } from '../_baseline.mjs';
import { coreSrcSegments, filename, isTestFile } from '../_layout.mjs';

const STATE_EVENT_DOMAINS = new Set([
  'wallet',
  'compliance',
  'pam',
  'sportsbook',
  'promo',
  'casino',
]);

const SCHEMAS_DIR = fileURLToPath(
  new URL('../../../packages/core/src/contracts/schemas', import.meta.url),
);

export function readInformationalTopics(source) {
  const block = source.match(/export const INFORMATIONAL_EVENT_TOPICS = \[([\s\S]*?)\] as const/);
  if (!block) {
    throw new Error(`INFORMATIONAL_EVENT_TOPICS not found in ${SCHEMAS_DIR}`);
  }
  return new Set([...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
}

let informationalTopics;

function informationalTopicSet() {
  informationalTopics ??= readInformationalTopics(
    globSync(['events.ts', 'events/**/*.ts'], { cwd: SCHEMAS_DIR })
      .map((file) => readFileSync(join(SCHEMAS_DIR, file), 'utf8'))
      .join('\n'),
  );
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

export const noBareEmitOfStateEvent = {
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
