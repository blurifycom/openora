---
name: module-author
description: >-
  Recipe for a whole new OSS module from a name and a brief: schema, contract,
  service, router, plugin.ts and tests. Use when a plan adds a module.
---

# module-author

Follow [the implementer brief](../deliver/implementer.md), plus this.

1. Read the target shape in `docs/standards/module-structure.md`; `packages/core/src/pam/player-note/` is a small module.
2. Run `pnpm gen module <domain> <name>`. It writes a paginated read module with its e2e test and registers it.
3. Extend: `schema/` (`propose-table-change` first), `contract/`, use cases (`pnpm gen use-case <module> <group> <name>`), `adapters/<vendor>/`, routes (`pnpm gen route`), `plugin.ts` (DI wiring only).
4. Run `pnpm regen`, then `pnpm verify`.

Done when the migration sits in the module's own `drizzle/migrations/`, the contract slice is exported through the domain barrel, every route has its E2E and every state change is audited.
