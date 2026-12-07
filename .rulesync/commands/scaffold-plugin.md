---
targets:
  - '*'
description: 'Generate a new overlay extension plugin under extensions/<name>/. Adds routes, providers, event handlers, job workers, agent tools, and agent action types without modifying core modules.'
---

Run `pnpm gen plugin $ARGUMENTS` in the repo root. Variants: `pnpm gen adapter <name> <TOKEN> <dependsOn>` for a vendor-adapter swap; `pnpm gen job-worker <name>` for a background-job worker.

The generator creates `extensions/<name>/plugin.ts` and registers it in `extensions.config.ts`. Then implement `register(ctx)`. It only declares: a timer, connection, file or network read, process listener, global or `process.env` write goes in a `provide()` or router factory, closed with `c.onDispose()`, because a boot that selects a service registers every plugin into a throwaway container to learn which ports it binds, then drops it (ADR-0069). When `extensions.config.ts` exports `services` from `defineServices`, the generator adds the new plugin to `placement` on the service of its `dependsOn` target (an adapter swap), or on the first declared service when there is none or the target has no placement, and refuses before writing a file when it cannot read the `services` list or the `placement` object; move it to its home service there, or mark it `kind: 'infra'` to load it in every service, since a module no service is home to fails the compile. Other services load it routeless only for a `dependsOn` or a required or control port it binds, never for an optional port (ADR-0069).

- `ctx.provide(TOKEN, factory)` - bind/override an adapter or service. Last registration wins, so an overlay loaded after the default-binding module replaces the default - keep the order in `extensions.config.ts` intentional. Sealed compliance tokens (`@openora/core/compliance`) are rejected at compile time + runtime.
- `ctx.routers.add(namespace, (c) => router)` - mount oRPC routes.
- `ctx.events.on(topic, handler)` - subscribe to the typed `EventBus`.
- `ctx.triggers.listen((trigger, payload, envelope) => ...)` - hear the domain events the operator allow-listed as agent triggers (`agents.triggers.topics`). Delivery is at-least-once: dedupe on `envelope.eventId`, and drop what is older than you care about by `envelope.occurredAt`, since a topic listed again can replay its backlog. The payload is raw and may hold personal data, so never hand it to a model. Enqueue a job and return: a slow listener delays the topic's other handlers.
- `ctx.jobs.worker({ queue, schema, handler, onDeadLetter? })` - process jobs off the `JOB_QUEUE` seam (ADR-0014). Enqueue from a service via `enqueue(queue('name'), payload, { idempotencyKey, delayMs, attempts, backoff })`. Handlers must be idempotent (at-least-once).
- `ctx.mcp.tool(defineMcpTool({...}), (c) => async (input, run) => output)` - register an agent tool, a read a model makes during a run.
- `ctx.actions.register(defineActionType({...}), (c) => ({ precondition, execute }))` - register an agent action type, a change a model may only propose. `execute` performs nothing on a replay while its effect still holds, and answers `already_applied`.

Both are served only through the `MCP_KERNEL` token, which checks IAM, validates input, applies the output allow-list and audits every tool call and action execution; a shape it cannot serve fails boot with the fix (ADR-0042). The one-argument `ctx.mcp.tool(definition)` still registers but the kernel does not serve it.

Tables go in the plugin's own `schema/index.ts` (Drizzle `pgTable`), then `pnpm regen`.

This repo is headless - plugins are server-side only; UI extensions live in the consumer frontend.

Finish with `pnpm verify` (wiring compiles, boundary lint passes) and tell the user what was generated and what to fill in.
