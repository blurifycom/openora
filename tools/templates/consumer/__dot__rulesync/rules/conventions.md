---
root: false
targets:
  - '*'
globs:
  - 'apps/**'
  - 'packages/**'
  - 'tools/**'
  - '*.config.*'
  - 'package.json'
description: Engineering code conventions (TS, DB, frontend, testing, git) - the always-on core, with a routing table to full detail in docs/standards/.
---

# Engineering conventions

The always-on core of the code standard: what you must obey while typing. Detail, examples, and
rationale live in `docs/standards/` - read the one file that matches the change instead of
carrying all of it. The enforced import graph lives in `oss-boundaries`; Playwright rules in
`e2e-conventions`; the always-on UI and SQL cores in `frontend-conventions` and `db-conventions`.

| Change you are making                 | Read first                           |
| ------------------------------------- | ------------------------------------ |
| schema, type, enum-like value set     | `docs/standards/types.md`            |
| function, service method, constructor | `docs/standards/functions.md`        |
| new package, overlay, module layout   | `docs/standards/module-structure.md` |
| a comment or JSDoc                    | `docs/standards/comments.md`         |
| error class, catch, money path        | `docs/standards/errors.md`           |
| a test                                | `docs/standards/testing.md`          |
| commit, PR                            | `docs/standards/git-delivery.md`     |
| PR description                        | `docs/standards/pr-description.md`   |
| a failing gate, a new lint rule       | `docs/standards/enforcement.md`      |
| React/UI component, page, styling     | `docs/standards/frontend.md`         |
| SQL, Drizzle, migration, seed         | `docs/standards/database.md`         |

`docs/standards/frontend.md` doesn't apply to a headless/api-only repo - delete it (and its row
above) if this repo has no UI apps.

## Philosophy

- Functional and declarative: pure functions, immutable data, composition. No stateful classes, no
  imperative accumulation loops.
- Explicit over magic: no decorators, no auto-discovery, no reflection. Every wiring point is a
  greppable typed call (`ctx.provide(TOKEN, factory)`).
- Self-documenting: the name carries the meaning (`percentChange`, not `d`).
- YAGNI then DRY: don't build for imagined futures; abstract on the third occurrence, not the
  first.
- Boring and consistent: match the surrounding code's idiom, naming, and density.

## Never (lint-enforced unless noted)

- `any` outside tests, `!` non-null assertions, `as` casts to silence the compiler (`as const` is
  fine). Two sanctioned casts: test doubles through one `mock<T>()` helper (never inline in a
  test), and a third-party inference boundary a library gives no honest way to satisfy (one cast,
  one-line `// Library boundary:` note).
- `interface`, TS `enum`, decorators, inheritance for reuse, default exports (exceptions:
  `*.config.*`, `plugin.ts`, Next.js App Router files).
- Hand-written duplicates of an inferrable type, re-inferring an imported schema, re-typing
  derived schema fields, ad-hoc/duplicated Zod schemas outside a module's `contract/`.
- Re-exporting types "to be nice" - import from where defined.
- Inline `fetch`/`axios` in module code - third-party access is a port + adapter bound at the
  composition root.
- Deep (`../../`+) relative imports that leave your module/zone, imports of another module's
  internals, import cycles, deep `dist/`/`src/` paths into another package.
- SQL anti-patterns (bare `timestamp()`, CamelCase identifiers, hand-edited migrations) - detail
  in `docs/standards/database.md`.
- Silent catches - log with context and rethrow. `ORPCError.message` rendered to a player - UI copy
  keys off `.code` + typed `.data` through `t()`.
- Comments of any kind in code, tests or config: inline, block, JSDoc, `TODO`, `FIXME`, `mock:`.
  Meaning goes into names, types and tests; a reason goes into the commit, the PR or an ADR. Only
  machine-read directives survive. Detail: `docs/standards/comments.md`.
- Workarounds: a call-site guard, retry, sleep, cast, flag or swallowed error that leaves the cause
  in place. Fix the root cause where every caller goes through, in the same change; a bug in
  `@openora/*` is fixed in core through a paired OSS change, never patched in the overlay. Cannot
  fix it now: stop and ask.
- Code in docs: no fenced blocks, snippets, example payloads or config excerpts. A doc describes
  the behaviour and references the file, function or script that implements it.
- An in-process test that mocks the database, a repository, or a sibling service - found one in
  the diff, delete it and replace it with the API E2E; never add to it.

## Always

- **Naming:** files `kebab-case.ts`, one concept per file, filename names the concept
  (`wallet.service.ts`, never `helpers.ts`); types `PascalCase`; values/functions `camelCase`;
  true global constants `SCREAMING_SNAKE_CASE`; Zod schemas `<Name>Schema` with inferred type
  `<Name>`; booleans read as predicates (`isActive`, `canEdit`); money is a decimal string plus a
  `currency` field alongside it, never `amountCents`; IO functions are verbs (`fetchInvoice`); names
  carry units and intent (`delayMs`, `maxRetries`).
- **One source of truth per shape** - infer, never hand-write: `z.infer<typeof XSchema>`,
  `typeof x.$inferSelect`. Full detail: `docs/standards/types.md`.
- **Literal config arrays/objects (option lists, key sets) use `as const`**, not an explicit union
  type annotation - let TypeScript infer the literal types.
- **Schema-first at every boundary** (HTTP, config, env, events); validate once at the edge, trust
  the type after.
- **Entity ids typed through their owning type** (`playerId: Player['id']`), never a bare
  `string`.
- **Guard clauses first, main path last; more than 3 params -> one named object** (a leading
  `tx` handle may stay positional). Always brace control statements, even one-liners (lint:
  `curly`). Detail: `docs/standards/functions.md`.
- **Construct objects by spread + override**, never a hand-copied field list.
- **Side effects at the edges**; money paths are transactional AND idempotent (a DB guard inside
  the transaction, not just an idempotency key). Detail: `docs/standards/errors.md`.
- **Typed, named error classes** from the shared factories, mapped to transport in the router's
  `mapErrors`.
- **Pin exact dependency versions** (no `^`/`~`); add a dependency deliberately - std lib or a few
  lines often beat a tree.
- **A feature or fix PR ships its own tests** - no separate test PR. It ships the change, the
  manual verification pass that proves it (drive the running stack by hand, attach a clip per acceptance
  criterion in the Evidence table, before and after screenshots for a look-only change, or the
  request/response sample for an API-only change, to the PR
  description), and the tests that pass exercised. The diff shows them; the description does not list them.
  Which tier each one belongs to, and how to run the manual pass: `docs/standards/testing.md`.
- **Green before review:** `/check` (typecheck + lint + unit tests) while iterating, `pnpm verify`
  on the committed tree before the PR (the `guard-mr` hook refuses to open one until it passed on
  HEAD). Conventional commits, lowercase subject (PR
  title too - a squash merge turns it into the commit), one PR per ticket (a story or a sub-task),
  however big - never split by size. Never push without explicit confirmation. The description
  follows `docs/standards/pr-description.md` (the ticket key, four always sections, and only the
  triggered sections the diff calls for, never an `N/A` heading) - no bare test-file list or CI
  checklist the diff and pipeline already show, no URLs, hostnames, secrets, or PII. Detail:
  `docs/standards/git-delivery.md`.
- **Fix the import, never work around a lint or boundary violation.** Agent rules are generated
  from `.rulesync/` via `pnpm gen:agents` - never hand-edit a generated file. Detail:
  `docs/standards/enforcement.md`.
