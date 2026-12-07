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
the literal ids of the plugin list, and `defineServices(extensions, { services, placement })`
(`packages/core/src/server/plugin-host/service-placement.ts`) takes a placement object with one key
per domain module. A missing, misspelled or extra key, a value outside the declared services and
an infra overlay in the placement are compile errors, with the same checks at runtime for lists
that lose their literal types. Infra overlays are not placed and load in every service.

**A process selects one service, or none.** `createApp({ service: services.select(name) })`, or
`services.parse(raw)` for a name read from the environment, which throws on an unknown name. No
service is the monolith, unchanged. `SERVICE_MANIFEST` is no longer read: a process that sets it
refuses to boot and points at `defineServices`. A selected service needs `SERVICE_NAME` and
`REALTIME_NAMESPACE`, and `EVENT_BUS_START_ID=0` and the job-worker hints key off a selected
service.

**The routeless set is derived.** A selected service loads its home modules and every infra
overlay with routes, then, without routes, every module a loaded one `dependsOn`, the binder of
each port it requires, each control port it declares (`boundBy` when named, `routesOnly` skipped
for a routeless owner), each optional port it reads, and the admin guard's host controls. When
several plugins bind a port the last one wins, as in the container, and `withoutRemoteModules`
runs first, so a module dropped for `CHAT_SERVICE_URL` or `MONEY_SERVICE_URL` is never pulled back
and the remote plugin that binds its ports is. A dependency missing from the plugin list fails the
boot at once; a required port still unbound after `configure` fails it with the module and port.

**The plugin list and the placement must agree.** A non-infra entry no service is home to fails
the boot. A placed id missing from the plugin list is logged at info and skipped, so one placement
can serve a plugin list that varies by environment.

**Plugins read the process's service from `ctx.service`.** `name` is `null` in a monolith,
`serves(id)` says whether a module is home here, and `loads(id)` whether it is loaded at all. Chat
refuses `IDENTITY_SERVICE_URL` where identity is served. `money-remote` and `chat-remote` are placed
like any module: on the service they are home to, a missing URL fails the boot; elsewhere they
bind nothing without it.

### Alternatives considered

- A `kind: 'remote'` entry loaded in every service, like an overlay. It would make the remote
  plugins' missing-URL check meaningless, since they could not tell a service that must reach the
  money service from one that runs it.
- Remote plugins only ever derived, never placed. Same loss, and the intent of the deployment
  would live nowhere in code.
- A `routes: false` override per placement. The derivation matched every hand list it replaced, so
  nothing needs one.

## Consequences

**Positive:**

- A split cannot forget a module, place one twice, or name one that does not exist; the compiler
  says so before a deploy.
- The routeless set follows the code. A new required or optional port pulls its binder in without
  an edit to any deploy file.

**Negative / trade-offs:**

- Breaking for every consumer that set `SERVICE_MANIFEST`. The changeset carries the migration.
- A consumer that selects services without splitting money must not place `money-remote` on a
  selected service that lacks `MONEY_SERVICE_URL`, or must drop it from its list. The same holds for
  `chat-remote`.
- The derivation registers every plugin into a throwaway container at boot to learn which ports
  it binds, so `register()` must stay declarative.

**Neutral:**

- `JOB_WORKERS` parsing is unchanged.
