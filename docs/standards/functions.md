# Functions, classes, and side effects

Detail for the "functional and declarative" line in `conventions`. Read this when writing or refactoring a function, a service method, or a constructor.

- **Pure functions with dependencies passed in; side effects at the edges.** A pricing function takes the cart and the rate as arguments - the caller owns the IO, the function never reads the rate inside.
- **Immutability - derive, don't mutate.** Build a new user with an extended roles list rather than pushing onto the existing array. In `packages/core/src` this is a full ban with no per-file exception:
  - **No `let` and no `var`** (lint: `oss-functional/no-let`), and no write to a parameter (lint: `no-param-reassign`). A value that depends on a choice comes from a function with early returns, a loop that collects is `map`, `filter`, `flatMap` or `reduce`.
  - **No list changed in place** (lint: `oss-functional/no-array-mutation`): no `push`, `unshift`, `splice`, `pop`, `shift`, `sort`, `reverse`, `fill` or `copyWithin`. `toSorted`, `toReversed`, `toSpliced` and `with` return a new list. A `push` on a stream or a router is not a list.
  - **No write to a property** (lint: `oss-functional/no-property-assignment`): no assignment, `++`, `delete` or `Object.assign` to an object that already exists. A React ref's `.current` and the fields an error class sets on itself are the exceptions.
- **A loop that awaits stays sequential.** A `for of` with `await` in its body is allowed, because money work runs one step after the other on purpose; never turn it into `Promise.all`. When it accumulates, use `foldAsync`, and read a table page by page with `walkPages`. A total over many rows folds into a new object per row, but a list that grows with the row count is built by `map` and `flatMap` or by the database: a spread inside a fold copies the whole list on every step.
- **State that has to live has one home.** A connection, a timer or a cache is held in `createCell` from `@openora/core/contracts`, created inside the factory that owns it. Its file is the only one the rules skip. A cell that only carries a value from one line to the next is a `let` in disguise: return the value instead.
- **Construct objects by spread + override, never hand-copy field-by-field.** When a new object mostly mirrors an existing one (a DB insert from a validated input, a patch, a re-shaped payload, a row -> DTO), spread the source and set only what differs (an insert spreads the validated input and overrides the server-computed fields, as in `packages/core/src/pam/player-note/service/player-note.service.ts`) - never re-list each field of the source by hand; adding a field to the schema would then silently drop it. The hand-written copy is pure noise that silently drifts the moment a field is added on one side. For a row -> DTO that only turns `Date`/`Decimal` into strings, use `serializeRow(row, { dateFields, decimalFields })`, not a manual map. Three cases keep fields explicit, and only these: (1) **order-sensitive serialization** - a hash/signature canonical form ties its bytes to key order, so list keys by hand and treat the list as append-only; (2) the source carries **fields the target must not receive** - spread then `.omit`/destructure them off, or list explicitly; (3) **null vs undefined matters at a boundary that won't coerce** - normalize once (coalesce a missing actor id to null once) rather than relying on a spread passing `undefined` through.

- **Logic is a function `(deps, input)`, not a class method** (lint: `oss-functional/no-class`). A service or an adapter is `createX(deps)`, which returns an object of functions; the port it fills is checked with `satisfies`. Only error classes stay classes.
- **A check every handler repeats is a middleware on the route.** `requireAdmin(adminGuard, resource, action)` on the procedure awaits `adminGuard.assert` and hands the handler a typed `context.admin`. Put it on the route, never on the router: route middleware runs after input validation, as a guard inside the handler does, and router middleware runs before it.
- **No inheritance for reuse - compose.** No decorators anywhere.
- **Short, single-purpose functions.** If you'd comment "// step 2" inside a function, extract it.
- **Guard clauses first, main path last.** Early-return the edge/simple cases up top; keep the biggest branch as the final unguarded return - flatter and easier to read than wrapping it in an `if`. Test the edge case that returns the input unchanged first, and let the heavy branch fall through to the final return.

- **Always brace control statements** - every `if`/`else`/`for`/`while` body in `{ }`, even one-liners (lint: `curly`). A braceless early return is a violation.

- **Don't annotate a return type TypeScript can infer** - the body is the single source of truth. Annotate ONLY when:
  - inference can't (recursion), or
  - you deliberately widen/narrow, or
  - it's a **published SDK export with no re-checking seam** - `/react` hooks + the typed client + plain-value `/server` helpers - where the explicit type IS the public contract (an inferred return silently leaks a refactor as a downstream breaking change).

  Routers, service methods, contracts, schemas, and plugins stay inferred: a seam re-checks them (oRPC validates handler output against the contract) or the type is an unspellable oRPC/Drizzle structure. Argument types always explicit.

- **More than 3 parameters -> a single named-object param.** Four or more positionals are unreadable at the call site (with seven positionals, which of three strings is which?) and silently break when two share a type. Pass one object and destructure; a leading handle like a `tx`/`trx` may stay positional. Applies to functions, service methods, and constructors alike. `insertIdempotentTransaction` in `packages/core/src/wallet/service/shared/insert-idempotent-transaction.ts` takes the handle plus one named object.

- **Named exports only - no default exports.** Two sanctioned exceptions: `plugin.ts` (the loader reads `mod.default`, `load-plugins.ts:85`) and `drizzle.config.ts` (drizzle-kit requires it).

## State and side effects

- **Side effects at the edges** (services, adapters, plugins, handlers), never in pure helpers. Informational events emit after commit via `emit`; money, compliance and RG events are written in the transaction via `emitInTransaction`.
- **Server state is owned by the data layer** - no ad-hoc shadow caches.
