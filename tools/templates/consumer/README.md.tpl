# {{name}}

An igaming platform built on the open-source `@openora/*` packages. This repo holds only
what is unique to your operation - branding, vendor adapters, and overlay plugins. The
core (auth, wallet, gaming, lobby, compliance, backoffice, CMS) is consumed as linked
packages and never forked.

This is a headless api consumer. Build your frontend (player web + admin backoffice)
in its own repo and talk to this api over HTTP via `@openora/react`.

## Layout

```
apps/
  api/          # Hono + oRPC API (:3001) - thin createApp entry + your extensions.config.ts
.rulesync/      # source of truth for agent rules, subagents, commands, skills
.claude/agents/ # generated AI agents
turbo/generators/ # turbo gen: plugin, adapter
```

## Prerequisites

The `@openora/*` packages install straight from npm - no sibling checkout needed. The generated
`devDependencies`/`dependencies` track the `latest` stable tag, so a fresh install always pulls the
newest release; pin an exact version if you need reproducible installs.

## Dev setup

Needs Node.js 22+ and Docker Desktop running.

```bash
pnpm install               # pulls @openora/* from npm
pnpm bootstrap             # .env, Postgres + Redis, schema, admin + demo data
pnpm dev                   # api :3001, docs at http://localhost:3001/docs
```

`pnpm bootstrap` is safe to re-run; that resets the demo data and the admin password. It logs the backoffice admin it created (`ADMIN_EMAIL` /
`ADMIN_PASSWORD` in `.env`). For a database that is not local, set `DATABASE_URL` in `.env` and run
`pnpm db:migrate` yourself; `pnpm db:seed` only seeds a local database.

The `oss` MCP server is declared in `.mcp.json`. Approve it in your editor, restart, then run
**`/start`** in Claude Code - it asks what you want to build and scaffolds it for you.

To pull the newest platform release, re-run `pnpm install` (the pin tracks the `latest` stable tag).

The API sends anonymous usage telemetry (a random instance id, the version, the Node.js runtime and
two active-player counts). Set `OPENORA_TELEMETRY_DISABLED=1` in `.env` to turn it off; every field
is listed at https://openora.ai/documentation/telemetry.

## Deploy

`compose.prod.yml` runs the app on one server with Docker: Postgres, Redis, a migration step, then
the API and chat as two services of the same image, behind a gateway that routes the chat paths
(`/chat/*`, `/social/*`, `/chat-command/*` and their `/backoffice` twins) to chat. Before the first start:

1. Copy the repo to the server, `pnpm-lock.yaml` included. Never commit `.env`.
2. In the server's `.env`, set fresh `AUTH_SECRET`, `WITHDRAWAL_PIN_HMAC_SECRET` and `INTERNAL_API_SECRETS`
   (`openssl rand -base64 32`) and `POSTGRES_PASSWORD` (`openssl rand -hex 32`). Postgres keeps
   the password from the first start; changing it later does not change the database.
3. Set `CORS_ORIGINS` and the `*_PUBLIC_API_URL` values to your real `https://` domains.
4. Bind a real mail sender: run `pnpm gen adapter`, pick `EMAIL_SENDER`, and point it at your
   provider (SMTP, SES, Postmark). In production the API refuses to boot without one.

```bash
docker compose -f compose.prod.yml up -d --build
```

The gateway listens on `127.0.0.1` only, port `API_PORT` (default 3001). Put a reverse proxy with TLS (Caddy, nginx) in front of it
for your public domain.

It seeds nothing: no backoffice roles and no admin yet, so nobody can log in. Create them with a
reference seed, see
[Seeding reference data (production)](https://github.com/blurifycom/openora/blob/main/docs/guides/downstream-consumer.md#seeding-reference-data-production).

A server first started on Postgres 16 and Redis 7 does not boot on Postgres 18 and Valkey 9: Postgres
stops on the old cluster in `postgres_data`, Valkey cannot read the Redis 7.4 files in `redis_data`. Before
the upgrade, let the queues drain, `pg_dumpall` the old database, then start on empty volumes and restore
the dump.

## Extending

| Need | Command |
|---|---|
| Overlay plugin (new behavior/routes) | `pnpm gen plugin` |
| Swap a vendor adapter (KYC / payment / notification) | `pnpm gen adapter` |

Register new plugins in `apps/api/src/extensions.config.ts`. Adapters that override a
default binding must be listed AFTER the module that owns the default (last registration of
a DI token wins).

## AI agents

`.claude/agents/` ships agents scoped to this repo, generated from `.rulesync/subagents/`:

- `implementer` and `reporter` - the cheap build and MR-text steps of `deliver`; an unattended run starts with `node tools/sdlc/role.mjs lead <key> --run`
- `planner` - plan a ticket or answer a domain question on its own: the blocking questions, or a plan with acceptance criteria and risk-driven test cases
- `tester` - attack a built change against the running stack, return a verdict table, add the tests, triage bugs; once tests and review pass, record the evidence (one clip per AC) on the final commit

The `deliver`, `review` and `babysit` skills run the work end to end; models per step are in `.rulesync/roles.json`, and `node tools/sdlc/check.mjs` gates a diff before any model reads it (it needs `gitleaks` on the PATH).

The `oss` MCP server (`.mcp.json`) gives them read-only inspection of the platform surface.

## Codex hook trust

Codex runs a new or changed hook only after you trust it: open `codex`, run `/hooks`, trust the hooks. Trust follows the content hash, so repeat it after every regenerate that touches them. `node tools/sdlc/preflight.mjs --runtime codex` (60 s probe) fails with that step while trust is missing; run it in setup, before an unattended run and before a cross-vendor review.

OpenCode is not supported: the guards do not run there.

The scaffold ships no CI job for `tools/sdlc/check.mjs`: here the check is enforced by the local hooks only.
