---
name: plugin-author
description: >-
  Recipe for an overlay plugin in extensions/<name>/ that extends the platform -
  routes, adapters, event handlers, job workers, agent tools - without touching
  core. Use when a plan adds or changes an overlay.
---

# plugin-author

Follow [the implementer brief](../deliver/implementer.md), plus this.

1. `list-extension-points` for tokens and event types, `list-routes` for collisions.
2. Scaffold: `pnpm gen plugin <name>`, `pnpm gen adapter <name> <TOKEN> <dependsOn>`, or `pnpm gen job-worker <name>`.
3. Declare everything through `register(ctx)`: `ctx.provide` (last registration wins, a `SealedToken` is rejected), `ctx.routers.add`, `ctx.events.on`, `ctx.triggers.listen` (at-least-once, raw payload never to a model), `ctx.jobs.worker` (idempotent), `ctx.mcp.tool` (a read a model makes), `ctx.actions.register` (a change a model may only propose).
4. `register()` only declares. Timers, connections, file or network reads, process listeners and env writes go in a `provide()` or router factory, closed with `c.onDispose()`: a boot that selects a service registers every plugin into a throwaway container it then drops, to learn which binds which port (ADR-0071).
5. Agent tools and action types are served only through `MCP_KERNEL`, which checks the admin's IAM grant and audits each call (ADR-0042). `execute` does nothing on a replay while its effect holds and answers `already_applied`.
6. To swap a vendor adapter, bind the token and load the plugin after the default-binding module in `extensions.config.ts`.

Never edit `packages/**` to make an overlay work, and never import another extension or a module's internals. Done when `pnpm verify` passes, the plugin boots and every state change is audited.
