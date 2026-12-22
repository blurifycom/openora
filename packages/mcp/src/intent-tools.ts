import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { loadCatalog } from './catalog.js';
import { classifyIntent } from './intent.js';
import { REQUIREMENTS_INTERVIEW, buildConsumerPlaybook } from './playbook.js';

function registerEnhanceIntent(server: McpServer) {
  server.registerTool(
    'enhance-intent',
    {
      description:
        'Turn a fuzzy "I want to build X" ask into a grounded, consumer-context brief. Uses the platform catalog (live module and adapter list) to return a classified intent, a requirements checklist to collect from the user, a step-by-step playbook using the consumer pnpm gen commands, and an acceptance-criteria stub.',
      inputSchema: {
        ask: z
          .string()
          .describe("The user's raw request, eg 'add a VIP loyalty tier with point tracking'"),
        kind: z
          .enum(['feature', 'adapter', 'ui-page', 'route', 'unsure'])
          .optional()
          .describe('Override auto-classification if you already know the kind.'),
      },
    },
    async ({ ask, kind }) => {
      const loaded = loadCatalog();
      const catalog = loaded?.catalog;
      const resolved = kind && kind !== 'unsure' ? kind : classifyIntent(ask);
      const ctx = {
        modules: catalog?.modules.map((m) => `${m.group}/${m.id}`) ?? [],
        tokens: catalog?.adapters.map((a) => a.token) ?? [],
      };
      const detected = kind && kind !== 'unsure' ? '' : ' (auto-detected)';
      const text = [
        '# Enhanced brief',
        '',
        '## Restated intent',
        `> ${ask.trim()}`,
        '',
        `## Classification: ${resolved}${detected}`,
        '',
        '## Requirements - collect these from the user FIRST (if not already gathered)',
        'A one-line ask is a starting point, not a spec. Your main job is to gather thorough requirements; the agents do the rest.',
        '',
        REQUIREMENTS_INTERVIEW,
        '',
        buildConsumerPlaybook(resolved, ctx),
        '',
        '## Acceptance criteria (derive from the requirements above)',
        '- [ ] Happy path works end to end',
        '- [ ] Edge cases handled',
        '- [ ] `pnpm check:types && pnpm check:lint` is green',
      ].join('\n');
      return { content: [{ type: 'text' as const, text }] };
    },
  );
}

function registerStart(server: McpServer) {
  server.registerTool(
    'start',
    {
      description:
        'Onboarding entry point. Call when the user opens Claude Code in a fresh consumer repo, says "start", "help me build X", or asks what they can do. Returns a structured onboarding script to follow: questions to ask, options to present, what to do with answers.',
      inputSchema: {
        ask: z
          .string()
          .optional()
          .describe(
            "Pass the user's raw ask if already known. Omit to get the full interactive flow.",
          ),
      },
    },
    async ({ ask }) => {
      const loaded = loadCatalog();
      const catalog = loaded?.catalog;
      const modules = catalog?.modules.map((m) => `${m.group}/${m.id}`) ?? [];
      const tokens = catalog?.adapters.map((a) => a.token) ?? [];

      const role = [
        '## Your role',
        'You are a requirements interviewer and orchestrator, NOT the implementer. Your one human-facing job is to collect thorough requirements from the user. Everything after that - scaffolding, code, tests - you delegate via the Task tool: `planner`, an implementer briefed with `.rulesync/skills/deliver/implementer.md`, and `tester`. Keep the user out of the loop after requirements are confirmed, except to resolve genuine decisions only they can make.',
      ].join('\n');

      if (ask) {
        const resolved = classifyIntent(ask);
        const playbook = buildConsumerPlaybook(resolved, {
          modules,
          tokens,
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: [
                '# Onboarding',
                `The user opened with: **${ask}**  (looks like: ${resolved})`,
                '',
                role,
                '',
                '## Step 1: gather requirements (the important part)',
                'That opening line is a starting point, not a spec. Interview the user now:',
                '',
                REQUIREMENTS_INTERVIEW,
                '',
                '## Step 2: delegate everything',
                'Once requirements are confirmed, call `enhance-intent` (ask = the confirmed requirements summary, kind = the detected kind), then follow its playbook - which hands the work to the agents. Do not implement directly.',
                '',
                playbook,
              ].join('\n'),
            },
          ],
        };
      }

      return {
        content: [
          {
            type: 'text' as const,
            text: [
              '# Onboarding - follow this script',
              '',
              role,
              '',
              '## Step 1: high-level intent (AskUserQuestion, single-select)',
              'Present AT MOST 4 options - AskUserQuestion rejects more, and it auto-adds an "Other" for anything else. This only routes the playbook, so keep it light:',
              'Question: "What do you want to build?"',
              '- New feature or behavior (bonus, campaign, player flow) -> kind: feature',
              '- Swap a vendor adapter (payment / KYC / notifications) -> kind: adapter',
              '- Add a UI page (player or backoffice) -> kind: ui-page',
              '- Explore / not sure -> kind: unsure',
              'A one-off API route or anything else: map the free-text answer to the closest kind (route -> feature, or unsure); enhance-intent will refine it.',
              '',
              '## Step 2: requirements interview (spend most of your effort here)',
              REQUIREMENTS_INTERVIEW,
              '',
              '## Step 3: delegate everything',
              'Call `enhance-intent` (ask = the confirmed requirements summary, kind = step 1). Then follow its playbook, which delegates to the agents:',
              '- `planner` formalizes requirements + acceptance criteria (and may surface gaps - if so, ask the user those, then continue).',
              '- an implementer builds it (`pnpm gen ...`, code).',
              '- `tester` writes/runs the E2E test.',
              'You orchestrate; you do not write feature code yourself.',
              '',
              `Platform modules: ${modules.join(', ') || '(catalog not loaded)'}`,
            ].join('\n'),
          },
        ],
      };
    },
  );
}

export function registerIntentTools(server: McpServer) {
  registerEnhanceIntent(server);
  registerStart(server);
}
