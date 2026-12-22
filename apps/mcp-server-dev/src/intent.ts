import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoPath, ADAPTERS_ZONE } from './repo.js';

type IntentKind = 'feature' | 'adapter' | 'ui-page' | 'route' | 'downstream-app' | 'unsure';

export function classifyIntent(ask: string): IntentKind {
  const a = ` ${ask.toLowerCase()} `;
  const has = (re: RegExp) => re.test(a);
  if (
    has(
      /\b(downstream|consumer repo|new project|new app|new repo|my own|standalone|bootstrap|spin up)\b/,
    )
  ) {
    return 'downstream-app';
  }
  if (
    has(
      /\b(payment|psp|stripe|adyen|kyc|onfido|identity check|sms|email|notification|vendor|adapter|gateway|provider integration)\b/,
    )
  ) {
    return 'adapter';
  }
  if (has(/\b(page|screen|dashboard|view|frontend|admin panel|backoffice page|player page)\b/)) {
    return 'ui-page';
  }
  if (has(/\b(endpoint|route|procedure|api method|rpc)\b/)) {
    return 'route';
  }
  if (
    has(
      /\b(module|feature|domain|tournament|leaderboard|jackpot|loyalty|bonus|cashback|mission|quest|reward|system)\b/,
    )
  ) {
    return 'feature';
  }
  return 'unsure';
}

export const ADAPTER_TOKEN_RE =
  /^export const (\w+)(?::\s*(?:Sealed)?Token<[^>]*>)?\s*=\s*(?:createSealedToken|createToken)/gm;

export function readAdapterTokens(): string[] {
  const dir = repoPath(...ADAPTERS_ZONE);
  if (!existsSync(dir)) {
    return [];
  }
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.ts') || f === 'index.ts') {
      continue;
    }
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(ADAPTER_TOKEN_RE)) {
      out.push(m[1] ?? '');
    }
  }
  return out.sort();
}

type PlaybookContext = { modules: string[]; tokens: string[] };

export function buildPlaybook(kind: IntentKind, ctx: PlaybookContext): string {
  const moduleList = ctx.modules.length
    ? ctx.modules.map((m) => `- ${m}`).join('\n')
    : '- (none yet)';
  switch (kind) {
    case 'feature':
      return [
        '## Where it goes',
        'A new business domain -> a new module under `packages/core/src/<domain>/<name>/` (registered in extensions.config.ts).',
        '',
        '## Existing modules (avoid name collisions)',
        moduleList,
        '',
        '## Playbook',
        '1. Delegate to the `planner` agent: turn this ask into requirements + acceptance criteria (player lifecycle, edge cases, regulatory).',
        '2. Pick the owning domain + a kebab-case name. Call `propose-table-change` for every table name you intend to add.',
        '3. Run `scaffold-module <domain> <name>` (MCP tool). In a consumer repo, an overlay is `pnpm gen plugin` instead.',
        '4. Extend the generated schema, contract, service functions and router. Add behaviour with `pnpm gen use-case <module> <group> <name>` and routes with `scaffold-route`.',
        '5. Admin routes use `requireAdmin(adminGuard, resource, action)`. Run `regen`, then `run-verify`.',
        '6. Build with the `deliver` skill (the `module-author` recipe for a new module) from the spec of step 1.',
      ].join('\n');
    case 'adapter':
      return [
        '## Where it goes',
        "A third-party integration -> implement the adapter interface under the owning module's `adapters/<vendor>/` dir and bind it to a DI token in that module's (or an overlay's) `plugin.ts`. Interfaces + tokens all live in `@openora/core/contracts`.",
        '',
        '## Adapter tokens available to override',
        ctx.tokens.length ? ctx.tokens.map((t) => `- ${t}`).join('\n') : '- (none found)',
        '',
        '## Playbook',
        '1. Confirm which token from the list above this vendor implements (eg PAYMENT_ADAPTER).',
        '2. Run `scaffold-plugin <vendor>-<category>` (or in a consumer: `pnpm gen adapter`).',
        '3. Implement the interface, then bind your impl to the token in `register(ctx)`. Ensure the overlay loads AFTER the default-binding module in extensions.config.ts (last registration wins).',
        '4. Never inline fetch/axios - all vendor calls go through the adapter.',
        '5. Run `run-verify`. Build it with the `plugin-author` skill.',
      ].join('\n');
    case 'ui-page':
      return [
        '## Where it goes',
        'The platform is headless and ships no UI - pages live in your own frontend repo and consume the api via `@openora/core/react`. The frontend owns all components and styling.',
        '',
        '## Playbook',
        '1. Implement the page in your frontend repo using `@openora/core/react` data hooks.',
        '2. Run `run-verify`. Build backend routes with the `deliver` skill.',
      ].join('\n');
    case 'route':
      return [
        '## Where it goes',
        "Add to the owning module's `router/`. Do not define ad-hoc Zod - import from the module `contract/` or `@openora/core/contracts`.",
        '',
        '## Existing modules',
        moduleList,
        '',
        '## Playbook',
        '1. Call `list-routes` first to confirm the route does not already exist.',
        '2. Run `scaffold-route <domain> <module> <METHOD> <path> [group|none] [public]`.',
        '3. Player routes resolve the caller from the verified better-auth session (getUserId); admin routes use `requireAdmin`.',
        '4. Run `regen` then `run-verify`.',
      ].join('\n');
    case 'downstream-app':
      return [
        '## Where it goes',
        'A brand-new operator repo that installs `@openora/*` from npm - it does NOT fork this repo.',
        '',
        '## Playbook',
        '1. Run `scaffold-app <target-dir>` (MCP tool) or `pnpm create:app ../<name> --name <name>`.',
        '2. In the new dir: `pnpm install && cp .env.example .env` (set DATABASE_URL + AUTH_SECRET) then `pnpm db:migrate`.',
        '3. Run `pnpm setup:mcp` in the new repo so its own agents get this same toolbelt, then `/start` there.',
        '4. `pnpm dev` boots api :3001. The frontend lives in your own repo consuming `@openora/core/react`.',
      ].join('\n');
    default:
      return [
        '## Not sure yet',
        'Ask the user one clarifying question to map the ask onto one of: feature (new module), adapter (vendor swap), ui-page, route, or downstream-app. Then re-run `enhance-intent` with the chosen `kind`.',
        '',
        '## What already exists (for grounding)',
        `Modules: ${ctx.modules.join(', ') || '(none)'}`,
        `Adapter tokens: ${ctx.tokens.join(', ') || '(none)'}`,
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
