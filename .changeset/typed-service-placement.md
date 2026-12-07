---
'@openora/core': minor
---

**Breaking:** `SERVICE_MANIFEST` is removed. A split deployment now declares its services and the one home service of every domain module in code, and a process selects one of them. `createApp` refuses to boot while `SERVICE_MANIFEST` is set.

- `defineExtensions(entries)` keeps the literal ids of a plugin list, and `defineServices(extensions, { services, placement })` checks at compile time that every domain module has exactly one home among the declared services. Infra overlays take no placement and load everywhere.
- `createApp({ service: services.select(name) })`, or `services.parse(raw)` for a name read from the environment. No service selected is the monolith, unchanged.
- A selected service serves its home modules and derives the rest without routes: dependencies and the binders of required, optional and control ports. No more `:no-routes` lists.
- A module in the plugin list that no service is home to fails the boot; a placed id missing from the list is logged and skipped.
- A selected service needs `SERVICE_NAME` and `REALTIME_NAMESPACE`.
- Plugins read the process's service from `ctx.service` (`name`, `serves(id)`, `loads(id)`). `money-remote` and `chat-remote` refuse to boot without their URL on the service they are home to.
- `pnpm create:service <name>` takes a service name only and scaffolds a host that selects it.

Migration:

1. In `extensions.config.ts`, wrap the plugin list in `defineExtensions` and export `services = defineServices(extensions, { services: [...], placement: { ... } })`, placing every module each old manifest selected (named without `:no-routes`) on that service, and every other module on the service that ran it, usually your main API.
2. In `main.ts`, pass `service: services.parse(process.env['APP_SERVICE'])` (or `services.select(name)`) to `createApp` when a service is configured, and nothing for the monolith.
3. Replace `SERVICE_MANIFEST` with that variable in every deploy file, and keep `SERVICE_NAME` and `REALTIME_NAMESPACE` as they are.
4. Drop the `:no-routes` entries: the boot derives them.

See `docs/guides/split-deployment.md` and ADR-0069.
