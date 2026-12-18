# MCP Server Setup

The `oss-dev` MCP server gives any AI agent read-only inspection of the platform's routes,
schemas, modules, events, and Drizzle tables - plus write tools to scaffold and verify. It
works with any MCP-compatible editor.

This page is about that development server, for coding agents working on this repository. To
query a running platform's data from an admin's MCP client, see
[Connect an MCP client to the platform](./mcp-transport.md).

## Zero-config setup: `pnpm setup:mcp`

The fastest way to wire MCP for Claude Code. Run it right after `pnpm install`. The command is `pnpm setup:mcp`, and it is idempotent and does three things against the current repo:

1. Ensures `.mcp.json` registers the MCP server (writes the `oss-dev` default if missing).
2. Adds every server name to `.claude/settings.json#enabledMcpjsonServers` so Claude Code
   trusts the server without a per-session prompt.
3. Installs the `/start` onboarding skill.

Then restart your editor (or run `/mcp`) and run **`/start`**: it asks what you want to build,
calls the `enhance-intent` tool to turn your fuzzy ask into a grounded spec (classified against
the decision tree, with live module and adapter context), and drives the right scaffold flow.

A `create:app` consumer needs no setup step: its generated `.mcp.json` already runs
`@openora/mcp` from `node_modules`.

## Server config

The server uses stdio transport (no port). Add an `oss-dev` entry under `mcpServers` in your editor's MCP config: type `stdio`, command `pnpm`, arguments `exec`, `tsx`, `--conditions=source`, and `apps/mcp-server-dev/src/main.ts`. The `source` condition loads the shared catalog tools from `packages/mcp/src/tools.ts`, so no build is needed first; without it run `pnpm -F @openora/mcp build` once. The repo's own `.mcp.json` holds the reference entry.

## Per-editor setup

| Editor             | Config location                                                                                         | Notes                     |
| ------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------- |
| **Claude Code**    | `.mcp.json` at repo root (already present)                                                              | Verify: `claude mcp list` |
| **Cursor**         | Settings > MCP, or `.cursor/mcp.json` at repo root                                                      | Use the entry above       |
| **Windsurf**       | Cascade settings > MCP Servers                                                                          | Use the entry above       |
| **Any MCP client** | `npx @modelcontextprotocol/inspector pnpm exec tsx --conditions=source apps/mcp-server-dev/src/main.ts` | Smoke-test in browser     |

## Available tools

### Read-only inspection (safe, no side effects)

| Tool                    | What it returns                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `read-agents-md`        | A named section from root AGENTS.md                                                        |
| `catalog-overview`      | Counts, adapter seams, module ids and config fields from the catalog: start here           |
| `list-adapters`         | Adapter swap-seams with interface, token, status and binding modules                       |
| `list-events`           | Domain events from the catalog (filter by query)                                           |
| `impact`                | Transitive importers of a file and the public entry points it reaches                      |
| `which-checks-apply`    | The scoped rules, owning standard and module directory for a path                          |
| `list-modules`          | All registered modules + their group, tables, routes                                       |
| `describe-module`       | Full module surface: tables + schemas + routes in one call                                 |
| `list-routes`           | oRPC route namespaces (filter by module name)                                              |
| `list-extension-points` | Exported events and adapter port interfaces                                                |
| `get-drizzle-schema`    | pgTable definitions across all modules (filter by module)                                  |
| `propose-table-change`  | Collision-check a new table name before adding it                                          |
| `schema-get`            | Find a Zod schema by name with its file location                                           |
| `docs-search`           | Full-text search across docs, README, and root AGENTS.md                                   |
| `db-query-readonly`     | Run a read-only SQL query against the dev database                                         |
| `list-slash-commands`   | List available slash commands (scaffold shortcuts)                                         |
| `enhance-intent`        | Turn a fuzzy "build X" ask into a classified, grounded brief + step-by-step playbook       |
| `start`                 | Onboarding entry point - call when user asks what to build; returns interactive Q&A script |
| `dev:infra`             | Start / stop / status local docker compose infra (postgres on :5432)                       |

### Write / scaffold (delegates to the same scripts humans use)

| Tool              | What it does                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `scaffold-module` | Creates a new module skeleton + registers it                                                                        |
| `scaffold-plugin` | Creates a new overlay extension skeleton                                                                            |
| `scaffold-route`  | Adds an oRPC route stub to a module                                                                                 |
| `scaffold-app`    | Bootstraps a new downstream consumer repo (api + web + backoffice) linked to this checkout                          |
| `regen`           | Runs drizzle-kit generate + catalog regeneration                                                                    |
| `run-verify`      | Runs `pnpm verify:changed` (scope changed, the default) or `pnpm verify` (scope full) and returns the failing lines |

## The consumer-facing server (`@openora/mcp`)

`oss-dev` (above) is the full toolkit for working _on_ this repo. There is a second,
read-only server - `@openora/mcp` (`packages/mcp`) - that ships to downstream
consumers for inspecting the platform surface (catalog-overview, list-adapters, etc.).
It reads `docs/catalog.json`, resolving it by walking up from `cwd`, then falling back to
`node_modules/@openora/mcp/docs/catalog.json`. The catalog is gitignored and generated on
install and by the husky hooks; `pnpm gen:catalog` regenerates it by hand.

Until it's published to npm, run it locally from the built `dist/`. Build it with `pnpm --filter @openora/mcp build` (rebuild after any source change), then add an `oss` entry under `mcpServers` in your editor's MCP config: type `stdio`, command `node`, and as its argument the absolute path to the `mcp` bin that `packages/mcp/package.json` declares, inside the built `dist/` of this checkout.

Note: a `create:app` consumer doesn't need this - its generated `.mcp.json` already runs
`@openora/mcp` from `node_modules`.

## Usage pattern for agents

1. `read-agents-md` to understand the decision tree.
2. `list-modules` to see what already exists.
3. `describe-module` to deep-dive before editing a specific module.
4. `propose-table-change` to check for collisions before adding a table.
5. The `scaffold-*` tools to create the skeleton.
6. `run-verify` to confirm nothing broke.

## Codex hook trust

Codex runs a new or changed hook only after you trust it: open `codex`, run `/hooks`, trust the hooks. Trust follows the content hash, so repeat it after every regenerate that touches them. `pnpm agents:preflight` (60 s probe) fails with that step while trust is missing; run it in setup, before an unattended run and before a cross-vendor review.

OpenCode is not supported: the guards do not run there.
