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

- `docs/catalog.json` is the generated surface: every module, table, route, event, adapter port, config field, agent tool and action type. Read it, or call the `oss-dev` MCP tools (`catalog-overview`, `list-modules`, `describe-module`, `list-routes`, `list-adapters`, `schema-get`, `docs-search`) instead of grepping.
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

- New module, route, table, seed, schema, enum, adapter, config, hook, or integration: use the matching generator and the topical standard named by `conventions`.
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

Delegate to the matching named agent; do not use a generic agent for a roster task. `planner` (a ticket or ask -> plan and test cases), `expert` (fuzzy ask -> requirements and acceptance criteria), `builder` (implement a plan), `module-author` (a whole new module), `plugin-author` (an overlay), `tester` (a hands-on walkthrough, attacks and a verdict table, plus the API tests it exercised), `docs` (prose audited against the code), `cleaner` (delete the surplus a branch added, before the PR), `operator` (consume the platform as a downstream operator would), and the reviewers `contract-reviewer`, `quality-reviewer`, `security-reviewer`.

# Engineering conventions

Use pure, composable functions and explicit typed wiring. Match local naming and structure. Prefer clear names, guard clauses, immutable construction, and side effects at boundaries. Reuse an existing helper before adding one.

| Change                                                  | Read first                           |
| ------------------------------------------------------- | ------------------------------------ |
| schema, type, enum-like value set                       | `docs/standards/types.md`            |
| SQL, Drizzle, migration, seed, DB tool                  | `docs/standards/database.md`         |
| function, service method, constructor                   | `docs/standards/functions.md`        |
| module, DI wiring, integration, cross-module dependency | `docs/standards/module-structure.md` |
| agent tool or action type                               | `docs/standards/module-structure.md` |
| error class or catch                                    | `docs/standards/errors.md`           |
| money movement or payment settlement                    | `docs/standards/money.md`            |
| wallet module surface or ledger invariant               | `docs/modules/wallet.md`             |
| rank ladder, rank rewards, account levels               | `docs/modules/gamification.md`       |
| deposit address, sweep, reconciliation, custody rules   | `docs/standards/custody.md`          |
| implementing or binding a payment/custody vendor        | `docs/adapters/`                     |
| KYC or responsible gambling                             | `docs/standards/compliance.md`       |
| audit production or consumption                         | `docs/standards/audit.md`            |
| async seam, event, job, or realtime                     | `messaging-and-microservices`        |
| test                                                    | `docs/standards/testing.md`          |
| comment or JSDoc                                        | `docs/standards/comments.md`         |
| prose doc, README, guide                                | `docs/standards/documentation.md`    |
| hook or typed client                                    | `docs/standards/react-sdk.md`        |
| commit or PR                                            | `docs/standards/git-delivery.md`     |
| failing gate or lint rule                               | `docs/standards/enforcement.md`      |

## Universal baseline

- Schema-first at trust boundaries. Infer types from their owning schema or row; do not hand-write duplicates.
- Literal config arrays/objects (option lists, key sets) use `as const`, not an explicit union type annotation - let TypeScript infer the literal types.
- No `any`, `interface`, decorators, reuse inheritance, suppressive casts, or default exports except `plugin.ts` and `drizzle.config.ts`.
- Keep third-party access behind an owning adapter port. Do not import another module's internals or create cycles.
- Zero comments in code, tests and config: no inline, block, JSDoc, `TODO`, `FIXME` or `mock:`. Meaning goes into names, types and tests; a reason goes into the commit, the PR or an ADR. Only machine-read directives survive, per `docs/standards/comments.md`.
- Fix the root cause, in the same change, where every caller goes through. No workaround, call-site guard, retry, sleep, cast, flag or swallowed error that leaves the cause in place, and no note explaining one. Cannot fix it now: stop and ask.
- Docs carry no code: no fenced blocks, snippets or examples, only references to files, functions and scripts, per `docs/standards/documentation.md`.
- Do not hand-edit generated artifacts: migrations, `docs/catalog.json`, or per-tool agent mirrors.
- State-changing work is transactional where its standard requires it. Money work is also idempotent with a durable database guard inside that transaction.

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
- A throwing handler is redelivered and dead-lettered to `oss:dlq:<topic>` after 5 deliveries (ADR-0045); plugin handlers are deduped per consumer via `processed_events`, a bare `bus.on` without a `consumer` is not.
- A Redis Streams deployment uses `SERVICE_NAME` as its durable consumer-group identity. Every independently deployed service sharing Redis needs a distinct name. A subscription that must run once per deployment, however many services load its plugin (the audit writer), passes `{ consumerGroup }` as the third argument of `ctx.events.on`; services of one deployment using the same group name compete for each event, and `createApp` scopes the name as `<REALTIME_NAMESPACE>/<group>` so two deployments sharing one Redis do not.
- A process runs one service or, with none selected, the monolith. The consumer's `extensions.config.ts` exports the plugin list through `defineExtensions` and a `services` value from `defineServices(extensions, { services, placement, remote })`, which gives every domain module exactly one home service (a missing, unknown or doubled placement is a compile error; infra overlays take no placement and load in every service; the remote modules `chat-remote` and `money-remote` are not placeable), and passes `services.select(name)` or `services.parse(raw)` (`null` when unset, the monolith; a blank value throws) to `createApp({ service })`, where `service` is required and the monolith passes `null` (ADR-0069). Core reads no selection variable itself; the consumer's `main.ts` picks the name. `SERVICE_MANIFEST` is no longer read: a process that sets it refuses to boot. A selected service loads its home modules with routes and derives the rest routeless: every module a loaded one `dependsOn`, the binder of each port it requires and of each control port it declares, and the binder of `AdminGuard`'s permission resolver and security policy; the last plugin to bind a port is the one pulled in. For every port a loaded plugin binds, the service also loads the binder the monolith resolves, the last to register it, routeless when it is homed elsewhere (an overlay that rebinds a wallet port loads on the wallet's home service), to a fixed point; the service registers its modules in the full install's dependency order and refuses the boot when a port resolves to another binder than in the monolith; a port the reached remote module binds is exempt, and a port whose resolved binder was dropped for a remote domain refuses the boot. Optional ports are not followed: a home module that needs an optional binder in its own service is the consumer's placement call. The modules of a domain (`chat`, or the money modules) share one home service wherever they are placed, `remote` or not. `remote` declares the domains a split reaches over the internal API: the domain's home service refuses its URL (`CHAT_SERVICE_URL`, `MONEY_SERVICE_URL`); every other service drops them and their `dependsOn` dependents, loads the remote module instead and refuses to boot without the URL; a service home to a module depending on a domain it reaches remotely, or loading an infra overlay that depends on one, refuses to boot; an undeclared domain's URL set in a selected service refuses the boot. The monolith keeps the env-driven drop. A non-infra module no service is home to fails the boot; a placed id missing from the plugin list is logged and skipped. Boot logs each `optionalPorts` entry left unbound with what its module skips. A split fails closed on controls: it refuses to boot while a loaded module's `controlPorts` entry (an RG limit, a geo check, an audit record) or an `AdminGuard` control is unbound and the plugin list has the module that binds it (any plugin that binds it, for a control without `boundBy`, such as the tag module's withdrawal screener), or that binder was dropped because it depends on a domain the service reaches remotely; a control no plugin is known to bind also refuses the boot while a module failed to register, a dropped dependent included (only a domain root this service reaches remotely refusing its own URL, chat's `RemoteDomainSelfRefusal`, is expected and does not count; any other register error of a dropped module does). A control marked `routesOnly` (identity's play-eligibility projection, which only identity's routes can need without wallet loaded) is enforced only where its module serves routes. Plugins read the process's service from `ctx.service` (`name`, `null` in the monolith; `serves(id)`). With no service selected nothing changes.
- `JOB_WORKERS` picks the job queues a process consumes (default all; names, `prefix*`, `!` to exclude). To keep a long-running queue off the API replicas, run an extra full instance with the same `SERVICE_NAME` and `JOB_WORKERS=<queues>`, and give the replicas `JOB_WORKERS=!<queues>`. Processes sharing a `SERVICE_NAME` load the same modules, every queue needs a consumer somewhere, and a handler never assumes it runs where its job was enqueued.
- The shipped Redis Streams and BullMQ drivers do not honor `orderingKey`; use an overlay when strict ordering is required.
- `REALTIME_TRANSPORT` is Redis Pub/Sub (`RedisPubSubRealtimeTransport`, auto-bound on `REDIS_URL`, no in-process fallback - ADR-0031) - fire-and-forget UI push, not a durable event: a message published while nobody is subscribed is simply lost, which is why a realtime channel carries a change _signal_ the client refetches, never the state itself. Channels, signals, presence and the revocation channel are prefixed with `REALTIME_NAMESPACE`, which defaults to `SERVICE_NAME`. The two are opposite requirements: `SERVICE_NAME` must differ per service (consumer group), `REALTIME_NAMESPACE` must match across the services that push to the same clients, and must differ between deployments sharing one Redis. A process that selects a service must set both, or the boot fails. A module a selected service loads without being its home is routeless (ADR-0050). It still binds its ports, but its router is discarded, so it serves no HTTP route, and it consumes nothing: the registry withholds its `events.on` handlers, trigger listeners and `jobs.worker` registrations, and the boot logs them as `notConsumed`. Its router factory still runs, because several modules construct the service their ports read inside it (the audit writer assigns `svcRef` there); a factory takes `options.mounted` and, when it is `false`, skips what guards the HTTP surface and upserts no schedule. Identity's sign-in, whose country gate lives in the compliance module, stays unserved where identity is routeless. A selected service that does not serve identity's routes (identity routeless or not loaded) resolves sessions read-only in its own database: no session refresh, no deletion of an expired row, no idle expiry, no last-seen stamp (`create-app.ts` sets `readOnly` on the session resolver and `recordsActivity` off in the session chain), so its database login needs no write on `session`; the validation is unchanged, and the identity service does the writing. Presence is forwarded: a due stamp is emitted as the outboxed `identity.session.seen` in a transaction of its own (a failure is logged, never refuses the request) and the identity owner stamps the session and the player's last-seen time, so a player active only there is not logged out as idle. Each module's home service must run somewhere (the monolith runs all), or its handlers, jobs and schedules run nowhere. A handler that updates state of its own process reaches every replica only through `REALTIME_TRANSPORT`. A `dependsOn` id missing from the plugin list fails the boot. `RealtimePresence`/`getOnlineUserIds` are shared across replicas via `RedisPresenceStore`, a per-channel sorted set scored by each member's last heartbeat and read with a TTL cutoff, so a crashed replica's members self-expire instead of lingering forever.
- Chat's block reads (`CHAT_BLOCK_READER`) and the transfer check (`CHAT_TRANSFER_CHECK`) reach a process that does not load chat through the chat service's internal API (ADR-0060): `POST /internal/v1/chat/blocks/{excluded,blocked,blockers}` and `POST /internal/v1/chat-commands/transfer-check`, answered only to the `SERVICE_NAME`s in `CHAT_BLOCK_READER_CALLERS` and `CHAT_TRANSFER_CHECK_CALLERS` (unset refuses every caller). The `chat-remote` plugin binds both ports to a client of them when `CHAT_SERVICE_URL` is set (`CHAT_SERVICE_NAME`, default `chat`; 500ms timeout; https required in production unless `CHAT_SERVICE_ALLOW_HTTP=true`); the chat plugin refuses to boot while `CHAT_SERVICE_URL` is set, so a port is never bound twice. `player-management` requires `CHAT_BLOCK_READER`, not the chat module. Admin grants for a chat service on its own database come from the iam owner: `POST /internal/v1/iam/admin-permissions/{grants,super-admin}` answers only the `SERVICE_NAME`s in `ADMIN_PERMISSION_CALLERS` (unset refuses), the chat plugin binds `ADMIN_PERMISSION_RESOLVER` to a client of it when `IDENTITY_SERVICE_URL` is set and caches nothing, and the chat plugin `dependsOn` iam so that binding wins (ADR-0060). Neither read is cached and both fail closed: a block read answers 503 `SERVICE_UNAVAILABLE`, a transfer check refuses as `chat_unavailable`. The remote check runs on a transaction of the chat service's own, so it holds no block lock past its answer; a remote caller calls `checkChatTransfer` again after its ledger rows, before commit, and rolls back on any refusal, or when a counterpart is blocked.
- Chat and social read identity data through the `ACCOUNT_READER` port, never by joining identity or profile tables. Identity binds the same-database reader, live on every read. Chat on a database of its own sets `IDENTITY_SERVICE_URL` (the identity service's private origin), `IDENTITY_SERVICE_NAME` (its `SERVICE_NAME`, default `monolith`) and `INTERNAL_API_SECRETS`; it then reads over the ADR-0054 internal API with a 500ms timeout and keeps each account it asked for 30s in a per-process cache of at most 10,000 entries; concurrent cold reads of one id share one call, and a miss is never cached. Past 10,000 distinct accounts in play (a room roster or online count that large) reads go cold every time. Reads that decide a privilege or a privacy gate skip that cache (`{ fresh: true }`): every `AdminGuard` check, creating or accepting a room invite, the invite list's exclusion check, the viewer's staff check on a roster, and the closed / `allowFriendRequests` / `showOnlineStatusToFriends` reads in social. Only the chat plugin binds the remote reader, so social on a database of its own needs chat in the same process. The identity service answers only the callers named in `ACCOUNT_READER_CALLERS` (a comma list of `SERVICE_NAME`s; unset refuses every caller); this guards against misconfiguration only, because one install-wide secret signs as any caller name. A failed call fails closed: an access decision refuses, and a chat or social route answers 503 `SERVICE_UNAVAILABLE` on a timeout, network failure or 5xx (a 4xx, such as a caller missing from `ACCOUNT_READER_CALLERS` or clock skew, stays a 500); only the avatars on a history page and a message author's profile degrade. Chat on a database of its own also resolves sessions remotely: it binds `REMOTE_SESSION_RESOLVER`, and the `createApp` request middleware uses it instead of the local chain. Identity serves it at `POST /internal/v1/identity/session`, taking the forwarded `cookie` and `authorization` as body fields (the internal API strips session headers; chat forwards only the better-auth session cookie(s) and `authorization`, and a request with neither is unauthenticated without a call) and running `resolveSessionChain`, the one function the local middleware also runs: session, idle touch, 2FA flag, `touchLastSeen`. Callers are named in `SESSION_RESOLVER_CALLERS` (same shape and limits as `ACCOUNT_READER_CALLERS`; a separate list because this route accepts credentials; it also gates the admin-security route below). Chat caches a confirmed session 5s (`SESSION_CACHE_TTL_MS`) in a `TtlCache` (`@openora/core/server`, shared with the account reader) of at most 10,000 entries keyed by sha256 of the credential, coalesces concurrent asks for one credential, and never caches a refusal (unknown, expired, idle) or an answer a purge overtook. `identity.session.revoked`, `identity.sessions.revoked_all` and `identity.user.deactivated` purge the user: the handler runs on one chat replica (consumer group), so it republishes on `REALTIME_TRANSPORT` (`chat:session-purge`) and every replica drops the user's entries. The player's own sign-out emits no event, so it takes up to the 5s TTL to reach chat, as does a 2FA-requirement change. A call that cannot reach identity (timeout, network failure, 5xx) answers 503 `SERVICE_UNAVAILABLE` on a protected route (never a stale or guessed identity; public routes still serve); a 4xx or an unparseable reply is unauthenticated, 401. The first failure is logged, then at most one summary per 30s with the count and the last error kind. The purge payload is validated with zod; a malformed one is ignored with a warning. `AdminGuard` in remote mode reads the `context.auth` the middleware already resolved, with no second resolve. Admin security (enrolled 2FA, device binding, IP policy) is decided by identity, never by chat's database: chat binds `ADMIN_SECURITY_POLICY` to `RemoteAdminSecurityPolicy`, which posts to `POST /internal/v1/identity/admin-security` with the check, user, session, ip and user agent in the signed body, never caches a verdict, and fails closed (503 when identity is unreachable). With `bindSessionToDevice` on, the `session_intact` check also refuses an ended or missing session, in every deployment (it used to pass a missing row), so a revoked admin session is refused within the 5s window; with it off, a revoked admin session is cut short by the purge, else lives up to the 5s TTL. Chat's anonymous-capable reads answer 503 too when a forwarded session could not be looked up. Same boot checks as the account reader (one client, `IDENTITY_SERVICE_URL`). The boot fails when `IDENTITY_SERVICE_URL` is set in a process that serves identity itself (the monolith, or a service that is home to identity), and in production when it is not https unless `IDENTITY_SERVICE_ALLOW_HTTP=true` (for a service mesh that encrypts the hop inside the private network).

# Wallet

Routing only. Open the file you need; do not work from this list alone.

| Change                                                | Read                        |
| ----------------------------------------------------- | --------------------------- |
| Any balance change                                    | `docs/standards/money.md`   |
| This module's surface and its own invariants          | `docs/modules/wallet.md`    |
| Deposit address, sweep, reconciliation, custody rules | `docs/standards/custody.md` |
| Implementing or binding a custody vendor              | `docs/adapters/custody.md`  |
| Binding a synchronous PSP                             | `docs/adapters/payment.md`  |
