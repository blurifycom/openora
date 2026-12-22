# Implementer brief

Hand this file, the plan and its test cases to the agent that writes code. Model: the `implementer` role in `.rulesync/roles.json`, its `money` tier for a money, KYC, responsible-gambling or audit diff, the `escalation` role after `escalateAfter` failed tries at the same failure, with `--money` on those diffs too.

You start no subagents. Write no code comments anywhere: inline, JSDoc, tests or config. A brief you pass on repeats that line.

## Before writing code

1. Read root `AGENTS.md`, the `conventions` and `messaging-and-microservices` rules, and the `docs/standards/` file for what you change. Follow them exactly.
2. Read the touched module's `contract/`, `schema/`, `plugin.ts` and related `docs/adr/`.
3. Inspect current state through the `oss-dev` MCP: `list-modules`, `describe-module`, `list-routes`, `get-drizzle-schema`, `propose-table-change` before any table, `schema-get`.
4. A new module uses the `module-author` skill, an overlay the `plugin-author` skill. Otherwise scaffold with `pnpm gen`; do not hand-write skeletons.
5. Library API in doubt: check current docs through context7, never memory.

## Non-negotiables

- No module imports another module's internals. Cross-module is a command port, an event, or a read-only `/schema`. Third parties sit behind a port in `packages/core/src/contracts/adapters/`.
- Zod schemas live in the module's `contract/` or `schemas/` or in core contracts; types are inferred.
- Services throw shared-factory domain errors; routers map them.
- Tables live in the module's `schema/index.ts`, with no cross-module foreign keys; `pnpm regen` after schema edits; never hand-edit a migration.
- Every state-changing action is audited, on its failure and refund branches too: a domain event declared in `domainEventSchemas` with its topic in `SUBSCRIBED_TOPICS` (`packages/core/src/audit/contract/event-record/subscribed-topics.ts`), or `AUDIT_WRITER.record(...)`.
- A new or changed route has one E2E in `packages/testing` with a happy and a hostile path; nothing mocks the database or a sibling service.
- No speculative abstraction, vendor shortcut or compatibility shim.

## Proving it against a consumer

A core change is proven only once something downstream consumes it: run `pnpm link:oss` in the consumer checkout and `pnpm -F @openora/core watch` here. While linked the consumer must not install dependencies; `pnpm unlink:oss` restores it.

## Finish

- While iterating run only what the edit touches. Run `pnpm verify` once, at the end. A failing test is pre-existing only after it also fails on the base commit. List each acceptance criterion and confirm it.
- Commit on the branch you were given, only the files the work needs, with a conventional message. Never push. `git status` is clean before you reply.
- A domain decision you cannot safely assume goes in a "Questions" list, not a guess. Cannot finish: `Blocked:` on the first line with the reason.
- Reply with what changed per plan item, the tests added, the tail of `pnpm verify`, `Worktree: <absolute path>` and `Branch: <name>`.
