# ADR-0069: Typed service placement

**Date**: 2026-12-07
**Status**: Accepted
**Supersedes in part**: [ADR-0017](./0017-extraction-readiness-manifest-outbox-command-ports.md) (`SERVICE_MANIFEST`), [ADR-0049](./0049-per-process-job-worker-selection.md) (the manifest closure line), [ADR-0050](./0050-dependency-only-modules-provide-but-do-not-consume.md) (the `:no-routes` flag).

## Context

A split service chose its modules with `SERVICE_MANIFEST`, a comma-separated env string of module
ids with an `id:no-routes` flag for the modules it only required. The string lived in a deploy
file, apart from the plugin list it named, so nothing checked it until boot. A module added to the
plugin list was not in any manifest until someone remembered it. The routeless part had to be
written out by hand, about ten modules per split, and the boot error that printed the missing ones
was the only guide. Two services could both select a module, or none could, and either ran its
handlers twice or nowhere. The e2e suites carried four of these hand lists, and the parity check
written for this change found that every one of them left `bonus` and `profile` out, so the
wallet in each of those processes ran without the bonus deposit and grant ports, and identity
without player provisioning.

## Decision

**Each domain module has exactly one home service, declared in code.** `defineExtensions` keeps
the literal ids of the plugin list, and `defineServices(extensions, { services, placement, remote })`
(`packages/core/src/server/plugin-host/service-placement.ts`) takes a placement object with one key
per domain module. A missing, misspelled or extra key, a value outside the declared services and
an infra overlay in the placement are compile errors, with the same checks at runtime for lists
that lose their literal types. Infra overlays are not placed and load in every service. The remote
modules (`chat-remote`, `money-remote`) are not placeable: placing one is a compile error and a
runtime refusal.

**A process selects one service, or none.** `createApp({ service: services.select(name) })`, or
`services.parse(raw)` for a name read from the environment, which returns `null` for an unset
value and throws on a blank or unknown name. `service` is required, so a host that forgets it
fails to compile; `null` is the monolith, unchanged. Core reads no
selection variable itself (no `APP_SERVICE` in `createApp`): where the name comes from is the
consumer's `main.ts`, and a generated host selects its service by a literal name the compiler
checks. `SERVICE_MANIFEST` is no longer read: a process that sets it
refuses to boot and points at `defineServices`. A selected service needs `SERVICE_NAME` and
`REALTIME_NAMESPACE`, and `EVENT_BUS_START_ID=0` and the job-worker hints key off a selected
service.

**The routeless set is derived.** A selected service loads its home modules and every infra
overlay with routes, then, without routes, every module a loaded one `dependsOn`, the binder of
each port it requires, of each control port it declares (`boundBy` when named, `routesOnly`
skipped for a routeless owner), and of the admin guard's host controls. Optional ports are not
followed: following them pulled modules into services that only wanted a feature when it happened
to be there, and the derived sets then differed from every hand list they replaced. A home module
that needs an optional binder in its own service is the consumer's placement call. When several
plugins bind a port the last one wins, as in the container. For every port a loaded plugin
binds, the service also loads the binder the monolith resolves, the last to register it in
dependency order, without routes when it is homed elsewhere, until nothing new loads: an overlay
homed on one service that rebinds a wallet port loads on the wallet's home, so a split never
resolves a port to a different binder than the monolith. The service registers what it loads in
the install's own dependency order, the order the monolith registers in, not an order sorted from
its subset alone, and refuses the boot when a port it loaded resolves to another binder than the
install's. A port the reached remote module binds is
exempt; a port whose resolved binder was dropped for a remote domain refuses the boot. A dependency missing from the plugin
list fails the boot at once; a required port still unbound after `configure` fails it with the
module and port.

**Remote domains are declared, not placed.** `remote` lists the domains (`chat`, `money`) a split
reaches over the internal API. A domain's root modules share one home service, declared or not,
and a declared domain's home refuses the domain's URL (`CHAT_SERVICE_URL`, `MONEY_SERVICE_URL`). Every other selected service
drops the domain's modules and their `dependsOn` dependents before the derivation, loads the
domain's remote module routeless in their place, and refuses to boot without the URL. A service
home to a module that depends on a domain it reaches remotely, or loading an infra overlay that
does, refuses to boot, naming the module.
An undeclared domain is never reached remotely: a selected service refuses to boot while its URL
is set, and its remote module does not load. The monolith keeps the env-driven drop it had.

**The plugin list and the placement must agree.** A non-infra entry no service is home to fails
the boot. A placed id missing from the plugin list is logged at info and skipped, so one placement
can serve a plugin list that varies by environment.

**Plugins read the process's service from `ctx.service`.** `name` is `null` in a monolith and
`serves(id)` says whether a module is served with routes here. Chat refuses `IDENTITY_SERVICE_URL`
where identity is served.

### Alternatives considered

- A `kind: 'remote'` entry loaded in every service, like an overlay. It would make the remote
  plugins' missing-URL check meaningless, since they could not tell a service that must reach the
  money service from one that runs it.
- Remote plugins placed like any module. A placement could then put `money-remote` on the money
  service itself, or leave a service that needs it without it, and the env URL, not the code,
  still decided what loaded.
- Core reading a selection variable (eg `APP_SERVICE`) in `createApp`. A host that boots one
  service would then depend on its environment for what the compiler can check, so the name stays
  the consumer's to pass.
- A `routes: false` override per placement. The derivation matched every hand list it replaced, so
  nothing needs one.

## Consequences

**Positive:**

- A split cannot forget a module, place one twice, or name one that does not exist; the compiler
  says so before a deploy.
- The routeless set follows the code. A new dependency, required port or control pulls its binder
  in without an edit to any deploy file.
- What a service reaches remotely is in code next to the placement, and the URL is checked
  against it in both directions.

**Negative / trade-offs:**

- Breaking for every consumer that set `SERVICE_MANIFEST`. The changeset carries the migration.
- An optional binder a home module wants beside it must be placed there by hand.
- The derivation registers every plugin into a throwaway container at boot to learn which ports
  it binds, so `register()` must stay declarative.

**Neutral:**

- `JOB_WORKERS` parsing is unchanged.
