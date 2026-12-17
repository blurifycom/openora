---
name: module-author
description: >-
  Recipe for a whole new OSS module from a name and a brief: schema, contract,
  service, router, plugin.ts and tests. Use when a plan adds a module.
---

# module-author

Follow [the implementer brief](../deliver/implementer.md), plus this.

1. Read an existing module such as `packages/core/src/wallet/` for the file shape.
2. Run `pnpm gen module <name>`. It creates the files, registers the module in `extensions.config.ts` and wires a working `list` route. Fill the `// AGENT: implement here` regions and leave the wiring alone.
3. Fill in: `schema/index.ts` (Drizzle tables, `propose-table-change` first), `contract/index.ts` (the source of truth for routes), `service/` (plain async methods, no HTTP concepts), `adapters/<vendor>/` (port implementations), `router/index.ts` (thin wiring, admin guard first), `plugin.ts` (DI wiring only).
4. Run `pnpm regen`, then `pnpm verify`.

Done when the migration sits in the module's own `drizzle/migrations/`, the contract slice is exported through the domain barrel, every route has its E2E and every state change is audited.
