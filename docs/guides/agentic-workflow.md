# Agentic Workflow

Copy-paste recipes: what to type, in what order, for each common job. Each step says what you type and what happens; your only manual work is answering the questions an agent can't settle. `docs/guides/agent-quickstart.md` is the manual per-module walkthrough if you want to drive every step yourself.

One-time setup (once per clone): run `pnpm run setup`, which starts Docker, migrates the database, wires the MCP server, and installs dependencies.

First time on the platform? Let it onboard you - it interviews you for requirements, then delegates the build to the right agents. Run `/start`, optionally followed by a description such as a tournaments feature.

An unattended run starts with `node tools/sdlc/role.mjs lead <key> --run`; the deliver workflow in `docs/standards/skills/delivery.md` has the exit codes and the Orca and T3 forms.

## Implement a feature (end to end)

Run `/deliver` with a ticket id, a work-order path, or just a description of the feature. Add `--ask` to approve the plan and the push yourself.

It runs on its own and stops only for a question or a blocker:

1. The lead, one deep-model session, reads the input and the code it touches and writes a plan with test cases, or asks the questions only you can answer. Answer them and run `/deliver` again.
2. An `implementer` on the cheap model (the deep one for money, KYC, responsible gambling and audit) builds the plan in its own worktree and `tester` drives and attacks it. Two failed tries at one failure move it to the stronger model.
3. `pnpm sdlc:check` gates the diff, then one fresh-context review reads it.
4. It opens a draft PR and watches it until green. Run `/deliver` with the same ticket id later and it fixes red CI or handles new review comments.

An unattended run starts with `node tools/sdlc/role.mjs lead <key> --run`; the deliver workflow in `docs/standards/skills/delivery.md` has the exit codes and the Orca and T3 forms.

## Review code

`/review` reviews the current branch against `dev` in one fresh-context pass. Variations:

- `/review` followed by a PR number reviews your GitHub PR.
- The `--base` flag picks a different base branch, for example `stage`.
- The `--fix` flag also applies BLOCK and WARN fixes in the working tree.
- The `--ci` flag runs non-interactively and ends on a verdict line.

## Add a module / route / plugin by hand

When you want to drive implementation yourself instead of `/deliver`:

- `/scaffold-module` with a module name creates a new domain module, registered, with a working list route.
- `/scaffold-route` with a module name, an HTTP method, and a path adds a route stub to it.
- `/scaffold-plugin` with a name creates an overlay extension under `extensions/`.

Fill in the regions the scaffold marks with an `AGENT: implement here` comment (or tell the agent to), then after any schema or contract edit:

- `/regen` regenerates migrations and the catalog.
- `/verify` runs typecheck, lint, and unit tests, the same as CI.
- `/verify` with the `--filter` flag set to `@openora/core` scopes it to one package (faster).

`/verify` doesn't just run the checks - it fixes what fails (or explains why a test needs updating) and never reports done on red.

## Ship it

- `/pre-pr` runs the full local gate, including the drift check CI runs.
- `/deliver` opens the PR for work already on the branch, and `/babysit` looks after it until it merges.

## Record an architecture decision

Run `/adr` followed by the decision in a sentence, for example splitting the wallet into its own service.

## Ask before you build

Read-only inspection via the `oss-dev` MCP tools - any agent can answer these directly:

- What modules exist? The `list-modules` tool.
- Does a route for a feature already exist? The `list-routes` tool.
- What does a module's schema look like? The `get-drizzle-schema` tool, scoped with its `module` argument.
- Would a new table name collide? The `propose-table-change` tool.

## Change the agents themselves

1. Edit the source under `.rulesync/` (`rules/`, `subagents/`, `skills/`) - never the generated mirrors (`AGENTS.md`, `CLAUDE.md`, `.claude/`, `.github/`).
2. `pnpm gen:agents`
3. New/changed subagents load in a fresh session, not the current one.

## Ground rules (hold everywhere)

- Agents are read-only until you approve a plan; they never commit unless asked and never push without a per-action "yes".
- Every state-changing action must leave an audit entry - "no audit entry = not done".
- `pnpm verify` green before any PR; CI also rejects generated-artifact drift (`/pre-pr` catches it locally).
