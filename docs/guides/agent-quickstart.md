# Agent Quickstart

This guide walks an AI agent through implementing a module end-to-end using only slash commands and the MCP dev server. Human involvement: review + approve the PR.

## Assumptions

- `pnpm run setup` has been run (Docker up, DB migrated, dependencies installed).
- The `oss-dev` MCP server is registered in `.mcp.json` and your agent launches it automatically (stdio). No separate process to start. Verify: `claude mcp list` (Claude Code), or check MCP settings in Cursor/Windsurf. See `docs/guides/mcp-setup.md` for per-editor setup.

## Step 1: Understand the platform

Call the `read-agents-md` MCP tool three times, with the section set to "Mission", "Architecture pillars", and "Where does X go?". Read the output before proceeding. Do not skip this.

## Step 2: Check if the module already exists

Call the `list-modules` MCP tool. If the module is listed, use `describe-module` with its name to understand its current state.

## Step 3: Scaffold the module

Run the `/scaffold-module` command with the domain and the module name. This creates `packages/core/src/<domain>/<name>/` with all required files, wires the domain barrels + `@openora/core` exports + the contract slice, and registers it in `extensions.config.ts`.

## Step 4: Define the Drizzle tables

Edit `packages/core/src/<domain>/<module>/schema/index.ts`. Add `pgTable` definitions following these rules:

- No FK references to tables owned by other modules (use plain ID columns). Within your own module, `.references(() => table.id)` is fine.
- Table names are snake_case (a tournament entry table is named `tournament_entry`); the exported const is camelCase; the row type is `typeof <const>.$inferSelect`.

Check for table-name collisions before adding by calling the `propose-table-change` MCP tool with the snake_case table name.

Inspect the existing DB shape any time with `get-drizzle-schema` (pass `module=<name>` to scope). Then generate the migration with the `/regen` command.

## Step 5: Define schemas

Edit the module's `contract/` dir (`packages/core/src/<domain>/<module>/contract/index.ts`). It owns the route contract plus the request/response schemas and their `z.infer`'d types. Check if a shared schema already exists with the `schema-get` MCP tool (pass the entity name) and the `list-routes` tool.

If a shared schema exists in `@openora/core/contracts`, re-export it instead of duplicating.

## Step 6: Implement the service

Edit `packages/core/src/<domain>/<module>/service/<module>.service.ts`. Business logic only. Rules:

- Take `DrizzleService` (from `@openora/core/server`) + `EventBus` as constructor arguments (the module plugin builds the service from the container). Query through the `db` property of the injected `DrizzleService`; import operators (`eq`, `desc`, `sql`) from `drizzle-orm` and tables from `../schema/index.js`.
- Throw domain errors via `createDomainError(...)` from `@openora/core`.
- Never call external HTTP APIs directly - use an adapter interface from `@openora/core/contracts`.

## Step 7: Add routes

For each operation, run the `/scaffold-route` command with the module name, the HTTP method, and the path. A typical module gets a list route (GET on the plural collection path), a create route (POST on the same path), and a get-by-id route (GET on the collection path plus an `:id` segment).

Check existing routes first to avoid duplicates by calling `list-routes` with the module name.

## Step 8: Wire the plugin

Edit `packages/core/src/<domain>/<module>/plugin.ts`. Confirm the service is registered and the router is added through the plugin host.

## Step 9: Add frontend consumption layer

The platform is headless backend only - pages, components, and styling live in the downstream consumer repo. What you can add to the OSS:

- **A new data hook** (eg `useAdminUsers`, `usePlayerWallet`) -> `packages/core/src/react/hooks/`. `@openora/core/react` is the supported frontend consumption surface (data hooks, auth, realtime transport - no components).

## Step 10: Verify

Run the `/verify` command with the `--filter` flag set to `@openora/core`. Fix any typecheck, lint, boundary, or test failures before considering the work done.

## Step 11: Integration check

Start the API from a `pnpm create:app` app (in this repo `pnpm dev` only runs the MCP dev server; see the [Quickstart](./quickstart.md)) with `pnpm dev`. Then call a route manually with `curl` against `http://localhost:3001` to confirm end-to-end wiring: send a POST with a JSON content type and an empty JSON body to the module's collection path.

## Common pitfalls

- Forgetting `pnpm regen` after editing `src/schema/index.ts` - the migration and generated types will be stale.
- Importing from another module directly - use events or read its tables via the `@openora/core/<domain>/schema` subpath. Both boundary gates reject it: the `bun lint` `oss-boundaries/*` plugin (per-edit, specifier strings) and the whole-graph `pnpm check:boundaries` gate (catches transitive / re-export / dynamic-import / relative-path dodges too).
- Introducing an import cycle - rejected by `import/no-cycle` and the whole-graph `no-circular` gate. Break it by extracting a shared module, inverting a dependency, or moving the type to a contracts package.
- Declaring `interface` - use `type` (lint-enforced).
- Defining schemas inline in handlers - they must live in the module's `contract/` dir.
- Hand-editing the generated migrations - they are produced by `pnpm regen` (drizzle-kit). The source of truth is each module's `src/schema/index.ts`.
- Opening a PR with a failing `pnpm verify` - CI will reject it.
