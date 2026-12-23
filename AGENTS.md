# AGENTS.md

Canonical brief for AI agents and humans. Per-tool files are generated from `.rulesync/`; edit the source, then run `pnpm gen:agents`. Never hand-edit generated mirrors.

## Mission

Open-source, headless, plugin-based, AI-native igaming framework. Consumers extend modules, plugins, and adapters in their own repo; this repository ships backend contracts, runtime, SDK, tooling, and no consumer UI.

This is real-money regulated gambling. A defect here moves a player's money or breaks an operator's licence, so the money, KYC, responsible-gambling and audit standards get read before those paths change, not after. "Operator" is the company running an igaming on this platform; "player" is the person gambling. `docs/platform/glossary.md` defines the rest of the vocabulary.

## Repo map

- `packages/core/` - the one published package, `@openora/core`, exposed as subpaths. `src/<domain>/<module>/` holds every module; `src/contracts/` the shared schemas and adapter ports; `src/server/` the node engine (db, auth, kernel, plugin-host, `createApp`); `src/react/` the frontend consumption surface.
- `packages/testing/`, `packages/mcp/`, `packages/create-openora/` - test harness, the consumer-facing MCP server, the scaffolder.
- `apps/mcp-server-dev/` - the `oss-dev` MCP server this repo's agents use.
- `tools/` - generators (`gen/`), lint gates (`lint/`), db helpers (`db/`), consumer templates.
- `docs/` - `platform/` what it is, `guides/` how to do a job, `standards/` the rules, `adapters/` vendor binding, `modules/` a module's own surface, `adr/` why. `docs/catalog.json` is generated.
- `extensions.config.ts` - the one list of enabled plugins. An overlay lives in `extensions/<name>/` in a consumer's repo, not here.

## Orient before reading files

- `docs/catalog.json` is the generated surface: every module, table, route, event, adapter port, config field, agent tool and action type. Read it, or call the `oss-dev` MCP tools (`catalog-overview`, `list-modules`, `describe-module`, `list-routes`, `list-adapters`, `list-events`, `schema-get`, `docs-search`, `impact`, `which-checks-apply`) instead of grepping.
- `pnpm run setup` boots infra, migrates, and prints a summary. `pnpm verify` is the gate CI runs; it ends with `pnpm check:drift`.

## Load the right owner

- Universal engineering baseline and a topical routing table: `conventions`.
- Ticket, spec, or design context: `docs/agents/issue-tracker.md` - read the whole ticket, comments and images included, before planning or reviewing against it.
- Events, jobs, realtime, and outbox choices: `messaging-and-microservices`.
- Module boundaries, DI, ports, and shared helpers: `docs/standards/module-structure.md`.
- Money, compliance, and audit: read `docs/standards/{money,compliance,audit}.md` before changing those paths.
- Wallet, custody rails, and the payment seam: `docs/modules/wallet.md`, then `docs/standards/custody.md`.
- The touched module's contract, schema, plugin, and catalog entry define its current surface. A module carries a nested `AGENTS.md` only to point at its owning rule; rules themselves live in `.rulesync/rules/`.

## Quick destinations

- New module, route, plugin, adapter, config field, event, job worker, ADR, service, or app: run its generator, `pnpm gen module|route|plugin|adapter|config|event|job-worker|adr|service|app`. A table, seed, schema, enum, or hook has no generator: write it by hand to the topical standard named by `conventions`.
- Cross-module work: use a command port, domain event, shared contract, or read-only `/schema` subpath as defined in `docs/standards/module-structure.md`.
- Async or cross-process work: choose the channel in `messaging-and-microservices` before implementation.
- A bug: reproduce it before fixing it, as a failing E2E through `bootTestApp` or the flow against `pnpm dev`; the fix turns that same repro green. Fix the cause where it lives, in the shared function or the owning module, never a patch at the call site the report names or a comment explaining the nuance. Can't reproduce: say what you tried and ask, never fix a guess. A login or access you don't have: ask the user.
- Docs or generated configuration: edit canonical source only. `pnpm regen` owns generated artifacts; `pnpm gen:agents` owns agent mirrors.

## Root guardrails

- Headless means no frontend UI belongs here; consumers build over `@openora/core/react`.
- This repository is public. A client's or vendor's name, and a client's ticket id, must never appear in a file name or in file content - `pnpm check:hygiene` fails the build on either. Describe the behaviour or name the port instead; ticket ids belong in the commit message and the PR description.
- The `SealedToken` services in `packages/core/src/compliance/sealed.ts` (RG enforcement, KYC writes, AML/SAR, ledger writes, RNG) are the ones an operator may never override. Do not add a rebind path around one.
- Admin routes resolve the shared `AdminGuard` in `plugin.ts`; the handler's first statement awaits `adminGuard.assert(context, <resource>, <action>)`.
- Serialize `pnpm regen` and `pnpm gen:agents` across agents. They rewrite shared generated state; one owner runs each command after parallel edits finish.

## Code Review Rules

Report defects a reader can act on: a concrete input or state and the wrong result it produces. Rank money, compliance, and security findings first. Skip what `pnpm verify` already fails on (lint, format, types, module boundaries, hygiene) and pure style preferences.

`docs/catalog.json` is gitignored and the `oss-dev` MCP server runs only locally, so a hosted review has neither. Read the touched module's contract, schema, and `plugin.ts` directly.

### Money and ledger

- Check every change to a balance, ledger, payment, or settlement against `docs/standards/money.md`.
- Flag floating-point money, a money mutation without a database idempotency guard inside its transaction, a debit and credit that can commit apart, and an auto-approval path that fails open.

### Compliance and audit

- Check KYC and responsible-gambling changes against `docs/standards/compliance.md`, and state-changing actions against `docs/standards/audit.md`.
- Flag a limit checked outside the transaction and lock that moves the money, a player-state mutation without an audit record, any update or delete of audit rows, and a rebind path around a `SealedToken` service.

### Authorization and trust boundaries

- Flag an admin handler whose first statement does not await `adminGuard.assert(context, <resource>, <action>)`, a player route that reads or writes another player's resource, an unverified webhook, and a secret or PII written to a log or an error message.

### Contracts and data

- Flag a breaking change to a route contract, event payload, or adapter port without a migration path, a Drizzle schema change without its migration, and a cross-module write that bypasses the command port.
- Flag a hand-edited generated file (`AGENTS.md`, `docs/catalog.json`, Drizzle output) instead of its source.

### Tests

- A new or changed route needs an E2E through `bootTestApp` with the happy path and one hostile path, per `docs/standards/testing.md`. Flag a test that mocks the database, a repository, or a sibling service.

## The roster

The workflow lives in skills: `deliver`, `review`, `babysit`, and the `module-author` and `plugin-author` recipes. Delegate to the matching named agent, never a generic one for a roster task: `planner` (a plan or domain answer on its own, never inside `deliver`), `implementer` (build), `reporter` (commit and PR body), `tester` (a hands-on walkthrough, attacks and a verdict table, plus the API tests it exercised), `docs` (prose audited against the code), `operator` (consume the platform as a downstream operator would). Models per role live in `.rulesync/roles.json`. `pnpm sdlc:check` gates a diff before any model reviews it.

# Engineering conventions

Use pure, composable functions and explicit typed wiring. Match local naming and structure. Prefer clear names, guard clauses, immutable construction, and side effects at boundaries. Reuse an existing helper before adding one.

| Change                                                  | Read first                              |
| ------------------------------------------------------- | --------------------------------------- |
| schema, type, enum-like value set                       | `docs/standards/types.md`               |
| SQL, Drizzle, migration, seed, DB tool                  | `docs/standards/database.md`            |
| function, service method, constructor                   | `docs/standards/functions.md`           |
| module, DI wiring, integration, cross-module dependency | `docs/standards/module-structure.md`    |
| agent tool or action type                               | `docs/standards/module-structure.md`    |
| error class or catch                                    | `docs/standards/errors.md`              |
| money movement or payment settlement                    | `docs/standards/money.md`               |
| wallet module surface or ledger invariant               | `docs/modules/wallet.md`                |
| rank ladder, rank rewards, account levels               | `docs/modules/gamification.md`          |
| deposit address, sweep, reconciliation, custody rules   | `docs/standards/custody.md`             |
| implementing or binding a payment/custody vendor        | `docs/adapters/`                        |
| KYC or responsible gambling                             | `docs/standards/compliance.md`          |
| audit production or consumption                         | `docs/standards/audit.md`               |
| async seam, event, job, or realtime                     | `messaging-and-microservices`           |
| service placement, process role, or remote port binding | `docs/standards/deployment-topology.md` |
| test                                                    | `docs/standards/testing.md`             |
| comment or JSDoc                                        | `docs/standards/comments.md`            |
| prose doc, README, guide                                | `docs/standards/documentation.md`       |
| hook or typed client                                    | `docs/standards/react-sdk.md`           |
| commit or PR                                            | `docs/standards/git-delivery.md`        |
| PR description                                          | `docs/standards/pr-description.md`      |
| failing gate or lint rule                               | `docs/standards/enforcement.md`         |
| release, version bump, changeset, semver label          | `docs/standards/versioning.md`          |

## Releases and versioning

- Every pull request carries exactly one `semver:patch|minor|major` label. The triage job sets it from the classifier and only raises it; raise it by hand for a break the classifier cannot see.
- A `semver:major` pull request needs a `## Breaking change` section and prefers expand/contract over a removal.
- No changeset goes into a feature or fix pull request; the release PR writes them.
- Release only through the checklist in `docs/standards/versioning.md`, from `dev`, by tagging a commit that is already on `dev`.
- Never publish by hand: no `npm publish` or `changeset publish` from a workstation or an agent run.

## Universal baseline

- Schema-first at trust boundaries. Infer types from their owning schema or row; do not hand-write duplicates.
- Literal config arrays/objects (option lists, key sets) use `as const`, not an explicit union type annotation - let TypeScript infer the literal types.
- No `any`, `interface`, decorators, reuse inheritance, suppressive casts, or default exports except `plugin.ts` and `drizzle.config.ts`.
- Keep third-party access behind an owning adapter port. Do not import another module's internals or create cycles.
- Zero comments in code, tests and config: no inline, block, JSDoc, `TODO`, `FIXME` or `mock:`. Meaning goes into names, types and tests; a reason goes into the commit, the PR or an ADR. Only machine-read directives survive, per `docs/standards/comments.md`.
- Fix the root cause, in the same change, where every caller goes through. No workaround, call-site guard, retry, sleep, cast, flag or swallowed error that leaves the cause in place, and no note explaining one. Cannot fix it now: stop and ask.
- Docs carry no code: no fenced blocks, snippets or examples, only references to files, functions and scripts, per `docs/standards/documentation.md`.
- Do not hand-edit generated artifacts: a committed or drizzle-generated migration, `docs/catalog.json`, or per-tool agent mirrors.
- State-changing work is transactional where its standard requires it. Money work is also idempotent with a durable database guard inside that transaction.

# Deployment topology

Before changing the runtime, the plugin host or a `*-remote` plugin, read `docs/standards/deployment-topology.md`. It owns service placement (`defineServices`, ADR-0071), routeless modules, `JOB_WORKERS`, consumer groups, `REALTIME_NAMESPACE`, `chat-remote`, the account reader, the remote session resolver and the remote admin security policy.

# Messaging and microservices-readiness

Use the seams and contracts in code; this rule owns channel selection and the safety limits that affect a design.

| Need                                        | Channel                                          |
| ------------------------------------------- | ------------------------------------------------ |
| An answer or mutation now, including money  | Synchronous command port                         |
| A fact happened and others may react        | Domain event via `EventBus`                      |
| Durable, retryable, or scheduled work later | `JOB_QUEUE`                                      |
| Server-to-client push                       | `REALTIME_TRANSPORT` with an SSE `eventIterator` |

- Handlers and jobs are at-least-once: they must be idempotent. Money-adjacent work needs a durable database guard, not only an event ID or idempotency key.
- Money and any needed-now answer never travel over events. Use a synchronous, transactional command port.
- An event reporting a committed change on a money, compliance, KYC, RG or account-status path uses `emitInTransaction(tx, ...)` inside the same transaction (the outbox is always on). `emit()` is best-effort and only for informational, catalog and cache-invalidation events. Both throw on an invalid payload.
- A throwing handler is redelivered and dead-lettered to `oss:dlq:<topic>` after 5 deliveries (ADR-0045); plugin handlers are deduped per consumer via `processed_events`, a bare `bus.on` without a `consumer` is not, so pass one.
- Handlers of a topic run in separate lanes (ADR-0073). Each gets its events one at a time in order; pass `orderBy` with a payload field to let events of different keys overlap, up to ten. Order holds within one process, never across replicas or redeliveries.
- Handlers of a topic share the acknowledgement, so a handler slower than the arrival rate still slows the topic: enqueue a job for slow work.
- The shipped Redis Streams and BullMQ drivers do not honor `orderingKey`; use an overlay when strict ordering is required.
- A realtime message is a fire-and-forget change signal the client refetches, never the state itself: one published while nobody is subscribed is lost.
- Consumer groups (`SERVICE_NAME`, `consumerGroup`), `REALTIME_NAMESPACE`, service placement (`defineServices`) and routeless modules, `JOB_WORKERS`, `chat-remote`, the account reader, the remote session resolver and the remote admin security policy are owned by `docs/standards/deployment-topology.md`. Read it before changing how a process selects modules, queues or groups, or how a port reaches another service.

# Wallet

Routing only. Open the file you need; do not work from this list alone.

| Change                                                | Read                        |
| ----------------------------------------------------- | --------------------------- |
| Any balance change                                    | `docs/standards/money.md`   |
| This module's surface and its own invariants          | `docs/modules/wallet.md`    |
| Deposit address, sweep, reconciliation, custody rules | `docs/standards/custody.md` |
| Implementing or binding a custody vendor              | `docs/adapters/custody.md`  |
| Binding a synchronous PSP                             | `docs/adapters/payment.md`  |
