---
targets:
  - '*'
description: 'Add an oRPC route stub to an existing module. Args: <domain> <module> <GET|POST|PUT|PATCH|DELETE> <path> [group|none] [public]. Example: /scaffold-route engagement chat GET /rooms'
---

Parse $ARGUMENTS as: <domain> <module> <method> <path> [group|none] [public]. The domain is the module's dir under `packages/core/src/`.

Before adding, call the MCP tool `list-routes` to confirm the route doesn't already exist.

Run `pnpm gen route <domain> <module> <method> <path> [group|none] [public]` in the repo root; a module with service groups needs the group. The generator adds a contract procedure and a handler stub guarded by `requireAdmin`; pass `public` only for a route that must not be admin-only.

Then:

1. Replace the placeholder `.output(z.object({}))` with real input/output schemas (derive with `.pick/.omit/.extend`).
2. Implement the handler as one service call; admin routes keep the generated `requireAdmin`.
3. Add the use case with `pnpm gen use-case`. Audit any state-changing action.
4. `pnpm regen && pnpm verify`.
