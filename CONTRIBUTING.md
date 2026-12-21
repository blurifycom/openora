# Contributing

Thanks for jumping in. This guide gets you productive fast. The deep brief lives in
[AGENTS.md](./AGENTS.md) - read it before your first change; it is the canonical
source for architecture, naming, boundaries, and the "where does X go?" decision tree.

## Prerequisites

| Tool   | Version                                                       |
| ------ | ------------------------------------------------------------- |
| Node   | 26+                                                           |
| pnpm   | 12.21+ (`npm i -g corepack && corepack enable`)               |
| Docker | Postgres + Redis - required, the test suite runs against both |

## First run

```bash
pnpm install
pnpm run setup   # boots Docker (Postgres + Redis), runs migrations, prints a summary
pnpm db:seed          # demo data: admin + players + wallets + transactions + games
pnpm dev           # mcp dev server; the API runs from a `pnpm create:app` app
```

Backoffice login: `admin@oss.dev` / `password1234` (see `pnpm db:seed --help` for flags).

## Day-to-day commands

Scripts are grouped by prefix: `check:*` reports, `fix:*` rewrites, `gen:*` emits, `db:*` touches Postgres, `test:*` runs suites. Every `check:*` and `test:*` task goes through turbo, so repeat runs hit the cache.

| Command                   | What it does                                                        |
| ------------------------- | ------------------------------------------------------------------- |
| `pnpm dev`                | turbo dev across docs, mcp                                          |
| `pnpm verify`             | the full gate - build, every `check:*`, tests, then the drift check |
| `pnpm regen`              | tsconfig paths + drizzle generate + catalog                         |
| `pnpm check:types`        | `tsc --noEmit` across the workspace                                 |
| `pnpm check:lint`         | oxlint (incl. the `oss-boundaries/*` plugin)                        |
| `pnpm check:format`       | oxfmt in check mode                                                 |
| `pnpm check:boundaries`   | dependency-cruiser whole-graph boundary + cycle gate                |
| `pnpm check:shape`        | module layout conformance                                           |
| `pnpm check:deprecations` | fails on any use of a `@deprecated` symbol                          |
| `pnpm check:drift`        | regenerates the catalog and fails if the committed output is stale  |
| `pnpm fix:lint`           | oxlint `--fix`                                                      |
| `pnpm fix:format`         | oxfmt write + final-newline pass                                    |
| `pnpm test:unit`          | vitest, no external services                                        |
| `pnpm test:integration`   | service/router tests on `postgres-test` + `redis-test`              |
| `pnpm test:tools`         | `node --test` over `tools/__tests__`                                |
| `pnpm test:scaffold`      | scaffolds a throwaway module and verifies it, then cleans up        |
| `pnpm gen:agents`         | regenerate the per-tool agent files from `.rulesync/` via rulesync  |
| `pnpm db:migrate`         | apply every module's migrations                                     |
| `pnpm db:seed`            | demo data (idempotent)                                              |
| `pnpm db:setup:test`      | provision the integration-test database                             |

## Scaffolding (don't hand-roll)

```bash
pnpm gen module <domain> <name>  # new module under packages/core/src/<domain>/<name>
pnpm gen plugin <name>           # overlay extension under extensions/<name>/
pnpm gen route <module> <method> <path>
```

Each scaffolded file marks editable regions with `// AGENT: implement here` - fill those,
leave the wiring alone. After scaffolding a module/table: `pnpm regen && pnpm verify`.

## Branches

Branch off `dev` as `feat/*`, `fix/*` or `chore/*` and open the pull request back into `dev`. CI
(`.github/workflows/ci.yml`) runs `verify` on every pull request. The branch model, canary builds
and npm releases are for maintainers and live in [RELEASING.md](./RELEASING.md).

## Commits

Conventional Commits, **enforced** by `commitlint` (local `commit-msg` hook + CI) as
`type(scope): summary`. A non-conforming message blocks the merge.

- **Types:** `feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `ci`, `perf`, `build`, `style`, `revert`.
- **Scope is a fixed list, not free-form.** `commitlint.config.cjs` derives a `scope-enum` from the
  workspace - every `packages/*` and `packages/core/src/*` module dir, apps, plus meta scopes
  (`ci`, `deps`, `rules`, `repo`, `tooling`, ...). An unlisted scope fails the lint; omit the scope if
  none fits. Check a message with `pnpm commitlint --from HEAD~1`.
- One ticket = one PR, however big; stage explicitly (`git add <paths>`), don't sweep foreign changes with `git add -A`.
- No sensitive/internal data in messages - reference a ticket by bare key (`ABC-45`), never a URL.
- Sign off each commit (`git commit -s`) per the DCO (see License below).

```
feat(wallet): atomic debit command port
fix(audit): guard double-record on retry
chore(deps): bump zod to 3.24.0
```

Full standard: [`.rulesync/rules/conventions.md`](.rulesync/rules/conventions.md) > Git and delivery.

## Before you open a pull request

A maintainer reviews from the description first. A pull request with an empty one waits until it
has one, and the **Description has a goal** check stays red until it does. Every section but
Goal is bullets or a table, at most three bullets each.

1. **Start from an issue.** Link it on the first line with `Closes #<issue>`. For anything bigger
   than a typo or a small fix, open the issue first so the approach is agreed before you build it.
2. **Run `pnpm verify` locally.** It is the same gate CI runs. If you touched schemas or routes,
   run `pnpm regen` first and commit the generated output, or the drift check fails.
3. **Sign off every commit** with `git commit -s` (see [License](#license-and-contributions)).
4. **Fill in the description** from the template, at least the sections listed below.
5. **Check the triage job summary.** A bot labels the pull request by risk and semver, and the
   summary lists any extra section the diff needs (migration, env, endpoints). Edit the description
   to add it; the check re-runs on every edit.

What each section needs, at minimum:

- **Goal** - one or two sentences: what was wrong or missing, and what this change does about it.
- **Decisions** - each choice the issue did not settle: what you chose, what you didn't, and why. No real choice: one line saying the issue settled it.
- **Why** (optional) - for a fix, where you found it, the cause, and how you reproduced it, as three bullets.
- **What was tested** - the two or three cases most likely to break, not "tests pass".
- **Consumer impact** - what changes for someone using `@openora/core`, and whether it breaks them.

The full rules for each section are in
[docs/standards/pr-description.md](./docs/standards/pr-description.md).

## House rules (the short version - full list in AGENTS.md)

- Zod-first. Every shape is a schema; types are `z.infer`'d, never hand-written.
- No `any` outside `*.test.ts`. No inline `fetch`/`axios`. No decorators.
- Cross-module talk goes through events or contracts - never import another module's internals.
- Anything that touches the database is tested against real Postgres (`createTestDb` from
  `@openora/core/testing`), never a faked query builder. Only external vendors and cross-module
  ports are doubled.
- New functionality enters only via a plugin object. No auto-discovery, no magic.
- ASCII only in code. Short dashes (-) only.
- Don't hand-edit generated files: drizzle migrations, `docs/catalog.json`,
  and the rulesync-generated agent files (`AGENTS.md`, `CLAUDE.md`, `.codex/config.toml`,
  and the `.claude/` mirrors) - edit
  `.rulesync/` and run `pnpm gen:agents`.

## License and contributions

This project is dual-licensed: **AGPL-3.0-only** ([LICENSE](./LICENSE)) or a
commercial license from Blurify ([LICENSE-COMMERCIAL.md](./LICENSE-COMMERCIAL.md)).

For the dual-license model to work, contributions must be available under both.
By submitting a contribution (a commit, patch, or pull request), you:

- License your contribution to the project and its users under the AGPL-3.0-only
  (inbound = outbound), and
- Grant Blurify a perpetual, worldwide, non-exclusive, royalty-free right to use,
  relicense, and sublicense your contribution - including under the commercial
  license above - so it can be offered to commercial licensees.

You confirm you have the right to grant this (the work is yours, or you have
permission), per the [Developer Certificate of Origin](https://developercertificate.org/).
Sign off your commits with `git commit -s` (adds a `Signed-off-by` line).

You retain copyright in your contribution. If you cannot grant the commercial
relicensing right above, say so in your pull request so we can discuss before merging.

## Working with AI agents

The `oss-dev` MCP server (stdio, see `.mcp.json`) exposes
the schema registry, route catalog, plugin manifest, and scaffolders as tools. Start at
[docs/guides/agent-quickstart.md](./docs/guides/agent-quickstart.md).
