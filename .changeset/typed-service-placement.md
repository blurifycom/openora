---
'@openora/core': minor
---

**Breaking:** `SERVICE_MANIFEST` is replaced by typed service placement. A split deployment declares its services, the one home service of every domain module and the domains it reaches remotely in code, and a process selects one of them. No service selected is the monolith, unchanged. See `docs/guides/split-deployment.md` and ADR-0069.

New:

- `defineExtensions(entries)` keeps the literal ids of a plugin list.
- `defineServices(extensions, { services, placement, remote? })` checks at compile time that every domain module has exactly one home among the declared services, and returns `{ select(name), parse(raw) }`. `parse` returns `null` for an unset value and throws on a blank or undeclared name.
- `createApp({ service })` takes the selected service, or `null` for the monolith. Core reads no selection variable of its own; the consumer's `main.ts` passes the name.
- Infra overlays take no placement and load in every service. A selected service serves its home modules and derives the rest without routes: `dependsOn`, and the binders of required ports, control ports and the admin guard's controls.
- `CorePluginId`, the union of the core plugin ids `corePlugins()` returns, for typing a placement over core modules.
- `RemoteDomainSelfRefusal`, the error a plugin throws to refuse registering in a service that serves the module it would otherwise reach over a URL; the port probe of a selected service ignores it from a module that service drops.
- `pnpm create:service <name>` adds the name to the `services` of the root `extensions.config.ts` and scaffolds a host that selects it.

Breaking:

- `parseServiceManifest` and `applyServiceManifest` are no longer exported from `@openora/core/server`.
- `createApp` refuses to boot while `SERVICE_MANIFEST` is set.
- `ModuleRegistry` has a required `service` member (`{ name, serves }`); a hand-written registry must provide it.
- `loadPlugins` takes a `service` option, the selected service's name, which sets the `ctx.service` its plugins see.
- Test harness: `BootTestAppConfig.service` selects a service, `TESTING_ENTRIES` lists the platform entries and `splitService` builds a split in the private `@openora/testing`; `@openora/core/testing` exports `servicesByHome`.
- `remote` declares the domains (`chat`, `money`) a split reaches over the internal API. The domain's home service refuses its URL (`CHAT_SERVICE_URL`, `MONEY_SERVICE_URL`).
- A service that reaches a declared domain remotely refuses to boot without its URL.
- A selected service refuses a domain URL when that domain is not in `remote`.
- A service home to a module that depends on a domain it reaches remotely refuses to boot, naming the module.
- Optional ports are no longer followed when deriving a service's modules. A home module that needs an optional binder in its own service is placed beside it by the consumer.
- The remote modules `chat-remote` and `money-remote` cannot be placed; `remote` decides where they load.
- `CreateAppConfig.service` is required (`SelectedService | null`): a host that leaves it out fails to compile instead of booting the monolith.
- A selected service loads, for every port one of its plugins binds, the binder the monolith resolves (the last to register it), routeless when homed elsewhere; a port whose resolved binder a remote domain dropped refuses the boot.
- The money modules share one home service, and chat one, whether or not `remote` names the domain.
- An infra overlay that depends on a domain the service reaches remotely refuses the boot.

Migration:

1. In `extensions.config.ts`, wrap the plugin list in `defineExtensions` and export `services = defineServices(extensions, { services: [...], placement: { ... } })`. Place every module each old manifest selected (named without `:no-routes`) on that service, and every other module on the service that ran it, usually your main API. Remove `chat-remote` and `money-remote` from any placement.
2. Add `remote: ['chat']` and/or `remote: ['money']` for each domain a service reached through `CHAT_SERVICE_URL` or `MONEY_SERVICE_URL`. Keep the URL on the services that reach the domain, and unset it on the domain's home service.
3. In `main.ts`, pass `service: services.parse(process.env['APP_SERVICE'])` or `services.select(name)` to `createApp`; a monolith host with no services passes `service: null`.
4. In every deploy file, replace `SERVICE_MANIFEST` with that selection variable, and keep `SERVICE_NAME` and `REALTIME_NAMESPACE` as they are.
5. Place every money module (`wallet`, `bonus`, `gamification`, `gaming`, `betting`, `exchange-rate`) on one service, and give an infra overlay that depends on one of them a placement on that service instead of `kind: 'infra'`.
6. Drop the `:no-routes` entries: the boot derives them. Where a home module relied on an optional port's binder being listed beside it, place that binder on the same service.
7. A hand-written `ModuleRegistry` adds `service`; tests that booted a manifest select a service through `BootTestAppConfig.service` or `splitService`.
