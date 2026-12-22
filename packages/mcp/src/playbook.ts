import type { IntentKind } from './intent.js';

export function buildConsumerPlaybook(
  kind: IntentKind,
  ctx: { modules: string[]; tokens: string[] },
): string {
  const moduleList = ctx.modules.length
    ? ctx.modules.map((m) => `- ${m}`).join('\n')
    : '- (none yet)';
  switch (kind) {
    case 'feature':
      return [
        '## Where it goes',
        'New behavior in a consumer repo -> an overlay plugin (`pnpm gen plugin`). It can add routes, subscribe to events, and rebind adapters without touching OSS core.',
        'If this is a new business domain that should be in the OSS platform itself, open an issue on the OSS repo instead.',
        '',
        '## Existing platform modules you can hook into',
        moduleList,
        '',
        '## Playbook',
        '1. Spawn the `planner` agent (Task tool) to turn this ask into requirements + acceptance criteria (player journey, jurisdiction rules, edge cases). Skip only for a trivial change.',
        '2. Implement through an implementer briefed with `.rulesync/skills/deliver/implementer.md`: `pnpm gen plugin`, then in `register(ctx)` add routes (`ctx.routers.add`) and subscribe to events (`ctx.events.on`).',
        '3. Register the plugin in `extensions.config.ts` at the repo root.',
        '4. Spawn the `tester` agent to write/run a Playwright E2E test for the acceptance criteria.',
        '5. Run `pnpm check:types && pnpm check:lint`.',
        '',
        '## Agents',
        '- `planner` - requirements + AC (advisory, no code)',
        '- `tester` - E2E test + bug triage (OSS-core vs overlay)',
      ].join('\n');
    case 'adapter':
      return [
        '## Where it goes',
        'Swap a vendor implementation by implementing the adapter interface and binding it to the DI token.',
        '',
        '## Available adapter tokens',
        ctx.tokens.length
          ? ctx.tokens.map((t) => `- ${t}`).join('\n')
          : '- (run list-adapters for details)',
        '',
        '## Playbook',
        '1. If the adapter is compliance-sensitive (KYC/AML, PSP, geo), spawn the `planner` agent first to confirm jurisdiction requirements.',
        '2. Implement through an implementer briefed with `.rulesync/skills/deliver/implementer.md`: `pnpm gen adapter` (prompts for name + token), implement the interface, bind it in the generated plugin.',
        '3. Ensure the plugin is listed AFTER the module that owns the default binding in `extensions.config.ts` (last registration wins).',
        '4. Run `pnpm check:types && pnpm check:lint`.',
        '',
        '## Agents',
        '- `planner` - jurisdiction/compliance requirements (advisory)',
      ].join('\n');
    case 'ui-page':
      return [
        '## Where it goes',
        'The platform is headless - pages live in your own frontend repo and consume the api via `@openora/core/react`.',
        '',
        '## Playbook',
        '1. Implement the page in your frontend repo through an implementer briefed with `.rulesync/skills/deliver/implementer.md`.',
        '2. Spawn the `tester` agent to verify the page renders and behaves in a browser.',
        '3. Run `pnpm check:types`.',
        '',
        '## Agents',
        '- `tester` - browser verification',
      ].join('\n');
    case 'route':
      return [
        '## Where it goes',
        'Add a route inside an overlay plugin - create one with `pnpm gen plugin`, then add the oRPC procedure in `register(ctx)` via `ctx.routers.add`.',
        '',
        '## Existing modules with routes',
        moduleList,
        '',
        '## Playbook',
        '1. Implement through an implementer briefed with `.rulesync/skills/deliver/implementer.md`: `pnpm gen plugin` if no overlay exists, then add the oRPC route in `register(ctx)`. Admin routes must assert AdminGuard first.',
        '2. Run `pnpm check:types && pnpm check:lint`.',
      ].join('\n');
    default:
      return [
        '## Not sure yet',
        'Spawn the `planner` agent to frame the ask in domain terms, or ask one clarifying question to map it to: feature (overlay plugin), adapter (vendor swap), ui-page, or route. Then re-call `enhance-intent` with the chosen kind.',
        '',
        '## Platform surface',
        `Modules: ${ctx.modules.join(', ') || '(none)'}`,
        `Adapter tokens: ${ctx.tokens.join(', ') || '(none)'}`,
        '',
        '## Agents available in this repo',
        '- `planner` - domain/product requirements (advisory)',
        '- `tester` - E2E testing',
      ].join('\n');
  }
}

export const REQUIREMENTS_INTERVIEW = [
  'Interview the user with AskUserQuestion in small batches (2-4 questions at a time). Adapt to their answers, dig into anything vague, and keep going until you could hand a stranger a spec they could build from. Cover what applies - skip what does not:',
  '',
  '- Goal: what player or operator problem does this solve? what is the desired outcome?',
  '- Actors: who uses it - players, backoffice admins, affiliates, support?',
  '- Trigger: when/how does it start - user action, schedule, event, deposit, game round?',
  '- Data: what does it track? what entities/records/fields?',
  '- Value flow: does it move money, bonus credits, points, or free spins? which currency? get the exact amounts/rates.',
  '- Rules: eligibility, limits, caps, wagering requirements, cooldowns, expiry?',
  '- Lifecycle: what states does the entity move through (eg pending -> active -> settled -> expired)?',
  '- Compliance: any regulatory or responsible-gaming angle? which jurisdictions/markets?',
  '- UI: player-facing, backoffice, or both? what does each audience see and do?',
  '- Edge cases: failure, partial completion, concurrency, refunds/reversals, abuse?',
  '- Success criteria: how will the user know it works? what must be true?',
  '- Out of scope: what is explicitly NOT part of this?',
  '',
  'Then summarize the requirements back to the user as a short structured list and get an explicit yes before any building starts.',
].join('\n');
