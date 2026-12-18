#!/usr/bin/env node
import { extractAgentType, extractBrief, readPayload } from './_shared.mjs';

const payload = readPayload();
const ti = payload.tool_input ?? {};
const sub = extractAgentType(payload);

const GENERIC = new Set(['general-purpose', 'claude', '']);
if (!GENERIC.has(sub)) {
  process.exit(0);
}

const text = `${ti.description ?? ''}\n${extractBrief(payload)}`.toLowerCase();

const SKILL_BRIEFS = ['skills/review/skill.md', 'skills/deliver/implementer.md'];
if (SKILL_BRIEFS.some((brief) => text.includes(brief))) {
  process.exit(0);
}

const ROUTES = [
  { agent: 'tester', re: /\b(playwright|e2e test|end-to-end test|e2e coverage)\b/ },
  {
    agent: 'planner',
    re: /\b(acceptance criteria|responsible gaming|regulatory requirement|jurisdiction)\b/,
  },
];

const hit = ROUTES.find((r) => r.re.test(text));
if (!hit) {
  process.exit(0);
}

process.stderr.write(
  `Use the \`${hit.agent}\` agent for this task, not \`${sub || 'general-purpose'}\`: ` +
    `it has the tools, model and brief for this work. Start it again with agent type "${hit.agent}". ` +
    `If it does not fit, rephrase the description to say why.\n`,
);
process.exit(2);
