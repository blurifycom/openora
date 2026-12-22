# Module structure, DI, and ports

Detail for the boundary lines in `conventions`. Read this when creating a module, wiring DI, or adding an integration. Settled conventions - don't reopen.

## Module layering (`packages/core/src/<domain>/<module>/`)

| Layer    | File                        | Holds                                                                                                                                                         | Must NOT hold                    |
| -------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| schema   | `schema/index.ts`           | Drizzle `pgTable`s (snake_case via `casing: 'snake_case'`; datetimes ALWAYS `timestamp({ withTimezone: true })`); row types via `$inferSelect`/`$inferInsert` | logic                            |
| contract | `contract/index.ts`         | oRPC route contract + req/res Zod schemas - the single source of wire truth, exported as the module's `/contract` subpath                                     | logic, transport wiring          |
| service  | `service/<name>.service.ts` | ALL business logic; money in `db.transaction`; informational events after commit via `emit`, money/compliance/RG events in the tx via `emitInTransaction`     | HTTP/transport knowledge         |
| router   | `router/index.ts`           | thin oRPC wiring: resolve caller, call service, `mapErrors`                                                                                                   | business rules, SSE plumbing     |
| plugin   | `plugin.ts`                 | DI wiring only: `ctx.provide(...)`, `ctx.routers.add(...)`                                                                                                    | logic                            |
| adapters | `adapters/<vendor>/`        | concrete impls of adapter ports (`packages/core/src/contracts/adapters/`)                                                                                     | being imported by another module |

A layer that outgrows one folder splits into groups, one level deep and with the same group name in every layer: `service/<group>/<use-case>.ts`, `router/<group>.router.ts`, `contract/<group>.ts`, `schema/<group>.ts` and, for DI, `wiring/<group>.ts`. `router/index.ts`, `contract/index.ts` and `schema/index.ts` stay as the composition of their groups, so the public subpaths and the catalog do not change. The catalog generator follows the composition in `router/index.ts` and fails on a `*.router.ts` that nothing composes, except the unpublished `internal-*.router.ts`.

What keeps a split module readable, each one a gate in `docs/standards/enforcement.md`:

- A file in `service/<group>/` is named after what it exports: `approve-withdrawal.ts` exports `approveWithdrawal` or `ApproveWithdrawal`. Only `deps.ts` and `<group>.{errors,mappers,types}.ts` are named by role.
- Error classes live in the `*.errors.ts` of their group; any other class has its file to itself.
- An `index.ts` only imports and re-exports; in `contract/` and `router/` it also composes the groups.
- `plugin.ts` and `wiring/` pass the database on and never query it.
- A layer folder holds at most 12 files directly, then it splits into groups. A `router/` or `contract/` group has the name of a `service/` group.
- An exported name is declared once in `packages/core/src`.

Service methods are data-in/data-out; side effects (DB writes, event emits, adapter calls) at the edges.

A module's agent surface keeps the same split: tool and action-type contracts (`defineMcpTool` / `defineActionType`) in `contract/agent-tools.ts`, the registration and its factory in `plugin.ts` (`ctx.mcp.tool`, `ctx.actions.register`), the logic in the service. The MCP kernel serves them and refuses at boot a shape it cannot serve, naming the fix. A handler signals a declared error code by throwing `McpToolError`; anything else reaches the caller as an internal error. The kernel does not re-run a precondition before execution, so an executor re-checks its own state under its own lock, and a replay while its effect still holds performs nothing and answers `already_applied`. Core stores no proposals, so executors key on that state, which may record the proposal id (an agent's note does), and whatever stores proposals must not re-execute one it recorded as executed. ADR-0042.

## Dependency injection (no decorators, no reflect-metadata)

- Tokens are typed symbols: `createToken<T>('NAME')`, declared with the port in `packages/core/src/contracts/adapters/`.
- `Container` (`@openora/core/server`) wires factories: `register(token, factory)` (last-wins = overlay rebind), `get(token)` (lazy singleton), `onDispose(fn)`.
- Services take deps by type via constructor; never touch the container. `plugin.ts` builds them: `ctx.routers.add('wallet', (c) => createWalletRouter(new WalletService(c.get(DRIZZLE), c.get(EVENT_BUS), c.get(PAYMENT_ADAPTER))))`.
- A dep captured in a closure is a smell - make it a port + token (canonical fix: `MAIL_DISPATCH` in mail). A service never holds the container and fetches a port from it: each dependency is a constructor parameter of its port type, and `plugin.ts` does the resolving, as `WalletService` in `packages/core/src/wallet/service/wallet.service.ts` does.

Canonical wiring to copy: `packages/core/src/wallet/plugin.ts` (provides `PAYMENT_ADAPTER`, `WALLET_COMMANDS`, `ADMIN_WALLET_REPORTING`, then builds the router).

## Ports & adapters (hexagonal)

Ports = interfaces + tokens in `packages/core/src/contracts/adapters/` (`PAYMENT_ADAPTER`, `KYC_ADAPTER`, `MESSAGE_BROKER`, `JOB_QUEUE`, `REALTIME_TRANSPORT`, `EMAIL_SENDER`, ...). Adapters = impls in modules, bound in `plugin.ts`, swapped by a later-loading overlay re-`provide`ing the token. Services depend only on the port. A third-party integration is always a port + impl, never an inline `fetch`/SDK call.

## Cross-module communication (lint-enforced)

Sanctioned paths only: domain **events** (`EventBus`), **command ports** (a token the owner binds, eg `WALLET_COMMANDS`), shared **contracts**, read-only table reads via the owner's `/schema` subpath. Never import another module's internals (`no-cross-domain` = error; `pnpm check:boundaries` is the whole-graph gate). ADR-0015. A caller never imports another module's service; the owner binds a command port and the caller resolves its token from the container, as callers of `WALLET_COMMANDS` do.

Canonical seams to copy: `wallet -> tag` via `PLAYER_TAGS` (a required port, resolved lazily in the router factory), `tag -> wallet` via the `tag.withdrawal.screened` domain event (ADR-0059), which the tag module's optional `WITHDRAWAL_SCREENER` port feeds (ADR-0068), `compliance -> pam` via the `kyc.status.changed` domain event.

A port whose absence only degrades a feature, or already fails closed, goes in the plugin's `optionalPorts` with what the module skips without it; the boot logs each one left unbound. A port whose absence skips a money, compliance, authorization or audit control - an RG limit, a geo check, an audit record, a token revocation - goes in `controlPorts` instead, with the module that binds it (`wallet`, `gaming`, `identity`, `mail`). A full boot logs it the same way, since an install without that module has nothing to enforce; a selected service loads the module that binds it, and refuses to start while it is unbound and the plugin list has that module, because another process of the install enforces the control (ADR-0071). Mark it `routesOnly: true` when only the module's own routes reach what it guards: a service that loads the module routeless then boots without it. Leave `boundBy` out when a consumer overlay binds the port (the tag module's `WITHDRAWAL_SCREENER`): the boot then refuses while the port is unbound and any plugin in the list binds it. A plugin whose `register` needs env or config only its home service has declares the ports it may bind in `bindsPorts`, so other services read the declaration instead of registering it (`docs/standards/deployment-topology.md`).

Money + any needed-now mutation stay synchronous/transactional, never over events - use a command port: caller passes its own `tx` (`WALLET_COMMANDS.debit(tx, ...)`), atomic in-process yet splittable later; declare `dependsOn: ['<owner>']`. Cross-module schema reads are sanctioned but each one is an extraction blocker. ADR-0017.

**Never write a deep (`../../`+) relative import that leaves your own top-level dir under `packages/core/src/` - reach every other zone through the package's own `@openora/core/*` subpath.** A relative import is only for staying inside your own module/zone (`./schema/index.js`, `../db/index.js`). The moment a `..` would cross into another domain, slice, or engine zone, it's a `@openora/core/*` import instead:

- reaching the contracts zone -> `@openora/core/contracts` (never `../../contracts/...`)
- reaching engine helpers -> `@openora/core/server` (never `../../../server/kernel/...`)
- reaching shared errors -> `@openora/core/common/errors`
- a sibling domain's tables -> `@openora/core/<domain>/schema` (never `../../<domain>/schema`)
- a sibling slice -> that slice's `@openora/core/<domain>/<schema|contracts|plugins>/<slice>` subpath

Lint-enforced by `oss-module-shape/no-relative-zone-escape` (folded domains AND the contracts/server/react engine zones; only `scripts`/`common`/`testing` are exempt as the importing file). If a target has no subpath yet, add the export - don't reach for `../../../`.

## Database foreign keys - within a module only

`.references(...)` only between tables the SAME module owns (eg `chatMessage.roomId -> chatRoom.id`). A column pointing at another module's row (typically `userId`) stays a bare `uuid().notNull()` - no `.references`. A cross-module FK is unenforceable once tables split across services (ADR-0017), and Postgres doesn't auto-index the child column anyway. Cross-module integrity goes through a lifecycle event owners subscribe to - don't pre-wire orphan cleanup (users are deactivated, never hard-deleted).

## Reuse these shared helpers (do not re-roll)

| Need                                         | Use                                                                                             | From                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------- |
| first-row-or-throw                           | `findOneOrThrow(await db.select()..., new XNotFoundError(id))`                                  | `@openora/core/server`    |
| page offset                                  | `pageToOffset(page, limit)`                                                                     | `@openora/core/server`    |
| ownership guard                              | `assertOwnership(row.userId, callerId, error)`                                                  | `@openora/core/server`    |
| row -> DTO (Date/Decimal -> string)          | `serializeRow(row, { dateFields: [...], decimalFields: [...] })`                                | `@openora/core/server`    |
| not-found / ownership / conflict error class | `makeNotFoundError('Entity')` / `makeOwnershipError('Entity')` / `makeConflictError(name, msg)` | `@openora/core/server`    |
| a vendor protocol's own error reply          | `throw wireErrorResponse(status, body, { cause })` (400-599, JSON body, no oRPC envelope)       | `@openora/core/server`    |
| push subscription -> SSE async generator     | `createEventStreamGenerator((push) => svc.subscribe(push), { signal, prime })`                  | `@openora/core/server`    |
| canonical id/userId/pagination input         | `IdInputSchema` / `UserIdInputSchema` / `PageQuerySchema`                                       | `@openora/core/contracts` |

Use `findOneOrThrow` and `serializeRow` rather than re-rolling the first-row-or-throw check and the row-to-DTO mapping by hand; `packages/core/src/wallet/service/wallet.service.ts` shows them in use.
