---
targets:
  - '*'
description: 'Generate a new OSS module via turbo gen. Creates schema, contract, service, router, plugin.ts, a working `list` route, and wires the domain barrels, @openora/core exports, contract slice, and extensions.config.ts.'
---

Run `pnpm gen module $ARGUMENTS` (args: `<domain> <name>`, eg `casino tournaments`) in the repo root. The module lands in `packages/core/src/<domain>/<name>/`; the domain may be new.

The scaffold ships a buildable module - paginated `list` and `get` routes, their e2e test and the `view` admin resource. Run `pnpm gen:drizzle && pnpm regen && pnpm verify`, then extend it per `docs/standards/module-structure.md`: tables (`propose-table-change` via MCP first), contract, service functions, router. Add behaviour with `pnpm gen use-case <module> <group> <name>`. Audit every mutation.

Tell the user what was generated and what remains to fill in.
