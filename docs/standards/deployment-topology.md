# Deployment topology

Read this before changing how a process picks its modules, queues, consumer group or realtime
namespace, or how a module reaches a port another service owns: the `createApp` runtime under
`packages/core/src/server/runtime/`, the plugin host under `packages/core/src/server/plugin-host/`,
or a `*-remote` plugin. Channel choice and delivery semantics stay in the
`messaging-and-microservices` rule; the operator's walkthrough is
[split-deployment](../guides/split-deployment.md).

## Service identity

- A Redis Streams deployment uses `SERVICE_NAME` as its durable consumer-group identity. Every
  independently deployed service sharing Redis needs a distinct name.
- A subscription that must run once per deployment, however many services load its plugin (the
  audit writer), passes `{ consumerGroup }` as the third argument of `ctx.events.on`. Services of
  one deployment using the same group name compete for each event, and `createApp` scopes the name
  as `<REALTIME_NAMESPACE>/<group>` so two deployments sharing one Redis do not.
- Channels, signals, presence and the revocation channel are prefixed with `REALTIME_NAMESPACE`,
  which defaults to `SERVICE_NAME`. The two are opposite requirements: `SERVICE_NAME` must differ
  per service (consumer group), `REALTIME_NAMESPACE` must match across the services that push to
  the same clients, and must differ between deployments sharing one Redis. A process that selects
  a service must set both, or the boot fails.
- In a compose file the Valkey command starts with `valkey-server`. The image drops root only for
  that exact name, so a command left as `redis-server` still works but runs as root.

## Selecting a service with `defineServices`

- A process runs one service or, with none selected, the monolith. The consumer's
  `extensions.config.ts` exports the plugin list through `defineExtensions` and a `services` value
  from `defineServices(extensions, { services, placement, remote })`, which gives every domain
  module exactly one home service (ADR-0071). A missing, unknown or doubled placement is a compile
  error; infra overlays take no placement and load in every service; the remote modules
  `chat-remote` and `money-remote` are not placeable.
- The consumer passes `services.select(name)` or `services.parse(raw)` (`null` when unset, the
  monolith; a blank value throws) to `createApp({ service })`, where `service` is required and the
  monolith passes `null`. Core reads no selection variable itself; the consumer's `main.ts` picks
  the name. `SERVICE_MANIFEST` is no longer read: a process that sets it refuses to boot.
- A selected service loads its home modules with routes and derives the rest routeless: every
  module a loaded one `dependsOn`, the binder of each port it requires and of each control port it
  declares, and the binder of `AdminGuard`'s permission resolver and security policy. The last
  plugin to bind a port is the one pulled in.
- For every port a loaded plugin binds, the service also loads the binder the monolith resolves,
  the last to register it, routeless when it is homed elsewhere (an overlay that rebinds a wallet
  port loads on the wallet's home service), to a fixed point. The service registers its modules in
  the full install's dependency order and refuses the boot when a port resolves to another binder
  than in the monolith. A port the reached remote module binds is exempt, and a port whose
  resolved binder was dropped for a remote domain refuses the boot.
- Optional ports are not followed: a home module that needs an optional binder in its own service
  is the consumer's placement call. Boot logs each `optionalPorts` entry left unbound with what
  its module skips.
- The modules of a domain (`chat`, or the money modules) share one home service wherever they are
  placed, `remote` or not. `remote` declares the domains a split reaches over the internal API:
  the domain's home service refuses its URL (`CHAT_SERVICE_URL`, `MONEY_SERVICE_URL`); every other
  service drops them and their `dependsOn` dependents, loads the remote module instead and refuses
  to boot without the URL. A service home to a module depending on a domain it reaches remotely,
  or loading an infra overlay that depends on one, refuses to boot; an undeclared domain's URL set
  in a selected service refuses the boot. The monolith keeps the env-driven drop.
- A non-infra module no service is home to fails the boot; a placed id missing from the plugin
  list is logged and skipped.
- A split fails closed on controls. It refuses to boot while a loaded module's `controlPorts`
  entry (an RG limit, a geo check, an audit record) or an `AdminGuard` control is unbound and the
  plugin list has the module that binds it (any plugin that binds it, for a control without
  `boundBy`, such as the tag module's withdrawal screener), or that binder was dropped because it
  depends on a domain the service reaches remotely. A control no plugin is known to bind also
  refuses the boot while a module failed to register, a dropped dependent included; only a domain
  root this service reaches remotely refusing its own URL (chat's `RemoteDomainSelfRefusal`) is
  expected and does not count; any other register error of a dropped module does.
- A plugin that declares `bindsPorts` and fails to register on a service that does not home it
  does not count as failed there: the placement takes the declared ports as what it binds, so an
  overlay that refuses its missing vendor secrets in `register` no longer fails the services that
  do not hold them. A declared control port still refuses as a dropped or unloaded binder. Where
  the plugin registers cleanly, the placement uses the ports it bound and refuses the boot when one
  is missing from `bindsPorts`, as every boot that registers it does. Declare `bindsPorts` on any
  plugin whose `register` reads env or config only its home service has, and keep it complete: a
  port left out is caught only where the plugin registers.
- A control marked `routesOnly` (identity's play-eligibility projection, which only identity's
  routes can need without wallet loaded) is enforced only where its module serves routes.
- Plugins read the process's service from `ctx.service` (`name`, `null` in the monolith;
  `serves(id)`). With no service selected nothing changes.
- Each module's home service must run somewhere (the monolith runs all), or its handlers, jobs and
  schedules run nowhere.

## Routeless modules

- A module a selected service loads without being its home is routeless (ADR-0050). It still
  binds its ports, but its router is discarded, so it serves no HTTP route, and it consumes
  nothing: the registry withholds its `events.on` handlers, trigger listeners and `jobs.worker`
  registrations, and the boot logs them as `notConsumed`.
- Its router factory still runs, because several modules construct the service their ports read
  inside it (the audit writer assigns `svcRef` there). A factory takes `options.mounted` and, when
  it is `false`, skips what guards the HTTP surface and upserts no schedule.
- Identity's sign-in, whose country gate lives in the compliance module, stays unserved where
  identity is routeless.
- A selected service that does not serve identity's routes (identity routeless or not loaded)
  resolves sessions read-only in its own database: no session refresh, no deletion of an expired
  row, no idle expiry, no last-seen stamp (`create-app.ts` sets `readOnly` on the session resolver
  and `recordsActivity` off in the session chain), so its database login needs no write on
  `session`. The validation is unchanged, and the identity service does the writing.
- Presence is forwarded: a due stamp is emitted as the outboxed `identity.session.seen` in a
  transaction of its own (a failure is logged, never refuses the request), and the identity owner
  stamps the session and the player's last-seen time, so a player active only there is not logged
  out as idle.

## Job queues with `JOB_WORKERS`

- `JOB_WORKERS` picks the job queues a process consumes (default all; names, `prefix*`, `!` to
  exclude).
- To keep a long-running queue off the API replicas, run an extra full instance with the same
  `SERVICE_NAME` and `JOB_WORKERS=<queues>`, and give the replicas `JOB_WORKERS=!<queues>`.
- Processes sharing a `SERVICE_NAME` load the same modules, every queue needs a consumer
  somewhere, and a handler never assumes it runs where its job was enqueued.

## Realtime across replicas

- `REALTIME_TRANSPORT` is Redis Pub/Sub (`RedisPubSubRealtimeTransport`, auto-bound on
  `REDIS_URL`, no in-process fallback, ADR-0031): fire-and-forget UI push, not a durable event. A
  message published while nobody is subscribed is simply lost, which is why a realtime channel
  carries a change signal the client refetches, never the state itself.
- A handler that updates state of its own process reaches every replica only through
  `REALTIME_TRANSPORT`.
- `RealtimePresence` and `getOnlineUserIds` are shared across replicas via `RedisPresenceStore`, a
  per-channel sorted set scored by each member's last heartbeat and read with a TTL cutoff, so a
  crashed replica's members self-expire instead of lingering forever.

## Chat on another service: `chat-remote`

- Chat's block reads (`CHAT_BLOCK_READER`) and the transfer check (`CHAT_TRANSFER_CHECK`) reach a
  process that does not load chat through the chat service's internal API (ADR-0060):
  `POST /internal/v1/chat/blocks/{excluded,blocked,blockers}` and
  `POST /internal/v1/chat-commands/transfer-check`. They answer only the `SERVICE_NAME`s in `CHAT_BLOCK_READER_CALLERS` and
  `CHAT_TRANSFER_CHECK_CALLERS` (unset refuses every caller).
- The `chat-remote` plugin binds both ports to a client of them when `CHAT_SERVICE_URL` is set
  (`CHAT_SERVICE_NAME`, default `chat`; 500ms timeout; https required in production unless
  `CHAT_SERVICE_ALLOW_HTTP=true`). The chat plugin refuses to boot while `CHAT_SERVICE_URL` is set,
  so a port is never bound twice. `player-management` requires `CHAT_BLOCK_READER`, not the chat
  module.
- Neither read is cached and both fail closed: a block read answers 503 `SERVICE_UNAVAILABLE`, a
  transfer check refuses as `chat_unavailable`.
- The remote check runs on a transaction of the chat service's own, so it holds no block lock past
  its answer. A remote caller calls `checkChatTransfer` again after its ledger rows, before commit,
  and rolls back on any refusal, or when a counterpart is blocked.
- Admin grants for a chat service on its own database come from the iam owner:
  `POST /internal/v1/iam/admin-permissions/{grants,super-admin}` answers only the `SERVICE_NAME`s in
  `ADMIN_PERMISSION_CALLERS` (unset refuses). The chat plugin binds `ADMIN_PERMISSION_RESOLVER` to
  a client of it when `IDENTITY_SERVICE_URL` is set and caches nothing, and the chat plugin
  `dependsOn` iam so that binding wins (ADR-0060).

## Identity reads from another service: the account reader

- Chat and social read identity data through the `ACCOUNT_READER` port, never by joining identity
  or profile tables. Identity binds the same-database reader, live on every read.
- On an account's player, `closed` is true for a suspended account as well as a closed one, and
  `accountClosed` only for a closed one. Code that mirrors `player.account.closed` and
  `player.account.reopened` reads `accountClosed`, and falls back to `closed` only when the
  reader leaves that field out: lifting a suspension emits no reopened event, so state keyed on
  `closed` would never be undone.
- Chat on a database of its own sets `IDENTITY_SERVICE_URL` (the identity service's private
  origin), `IDENTITY_SERVICE_NAME` (its `SERVICE_NAME`, default `monolith`) and
  `INTERNAL_API_SECRETS`. It then reads over the ADR-0054 internal API with a 500ms timeout and
  keeps each account it asked for 30s in a per-process cache of at most 10,000 entries; concurrent
  cold reads of one id share one call, and a miss is never cached. Past 10,000 distinct accounts in
  play (a room roster or online count that large) reads go cold every time.
- Reads that decide a privilege or a privacy gate skip that cache (`{ fresh: true }`): every
  `AdminGuard` check, creating or accepting a room invite, the invite list's exclusion check, the
  viewer's staff check on a roster, and the closed / `allowFriendRequests` / `showOnlineStatusToFriends`
  reads in social.
- Only the chat plugin binds the remote reader, so social on a database of its own needs chat in
  the same process.
- The identity service answers only the callers named in `ACCOUNT_READER_CALLERS` (a comma list of
  `SERVICE_NAME`s; unset refuses every caller). This guards against misconfiguration only, because
  one install-wide secret signs as any caller name.
- A failed call fails closed: an access decision refuses, and a chat or social route answers 503
  `SERVICE_UNAVAILABLE` on a timeout, network failure or 5xx. A 4xx, such as a caller missing from
  `ACCOUNT_READER_CALLERS` or clock skew, stays a 500. Only the avatars on a history page and a
  message author's profile degrade.

## Sessions resolved by another service: the remote session resolver

- Chat on a database of its own also resolves sessions remotely: it binds
  `REMOTE_SESSION_RESOLVER`, and the `createApp` request middleware uses it instead of the local
  chain.
- Identity serves it at `POST /internal/v1/identity/session`, taking the forwarded `cookie` and
  `authorization` as body fields, and runs `resolveSessionChain`, the one function the local middleware also runs:
  session, idle touch, 2FA flag, `touchLastSeen`. The internal API strips session headers; chat
  forwards only the better-auth session cookie(s) and `authorization`, and a
  request with neither is unauthenticated without a call.
- Callers are named in `SESSION_RESOLVER_CALLERS`, with the same shape and limits as
  `ACCOUNT_READER_CALLERS`. It is a separate list because this route accepts credentials, and it
  also gates the admin-security route below.
- Chat caches a confirmed session 5s (`SESSION_CACHE_TTL_MS`) in a `TtlCache`
  (`@openora/core/server`, shared with the account reader) of at most 10,000 entries keyed by
  sha256 of the credential, coalesces concurrent asks for one credential, and never caches a
  refusal (unknown, expired, idle) or an answer a purge overtook.
- `identity.session.revoked`, `identity.sessions.revoked_all` and `identity.user.deactivated` purge
  the user. The handler runs on one chat replica (consumer group), so it republishes on
  `REALTIME_TRANSPORT` (`chat:session-purge`) and every replica drops the user's entries. The purge
  payload is validated with zod; a malformed one is ignored with a warning.
- The player's own sign-out emits no event, so it takes up to the 5s TTL to reach chat, as does a
  2FA-requirement change.
- A call that cannot reach identity (timeout, network failure, 5xx) answers 503
  `SERVICE_UNAVAILABLE` on a protected route, never a stale or guessed identity; public routes
  still serve. A 4xx or an unparseable reply is unauthenticated, 401. Chat's anonymous-capable
  reads answer 503 too when a forwarded session could not be looked up.
- The first failure is logged, then at most one summary per 30s with the count and the last error
  kind.
- `AdminGuard` in remote mode reads the `context.auth` the middleware already resolved, with no
  second resolve.

## Admin security decided by identity

- Admin security (enrolled 2FA, device binding, IP policy) is decided by identity, never by chat's
  database. Chat binds `ADMIN_SECURITY_POLICY` to `RemoteAdminSecurityPolicy`, which posts to
  `POST /internal/v1/identity/admin-security` with the check, user, session, ip and user agent in the
  signed body, never caches a verdict, and fails closed (503 when identity is unreachable).
- With `bindSessionToDevice` on, the `session_intact` check also refuses an ended or missing session,
  in every deployment (it used to pass a missing row), so a revoked admin session is refused within
  the 5s window. With it off, a revoked admin session is cut short by the purge, else lives up to
  the 5s TTL.

## Boot checks on `IDENTITY_SERVICE_URL`

- The account reader, the remote session resolver and the admin security policy share one client
  and the same boot checks.
- The boot fails when `IDENTITY_SERVICE_URL` is set in a process that serves identity itself (the
  monolith, or a service that is home to identity).
- In production the boot fails when it is not https unless `IDENTITY_SERVICE_ALLOW_HTTP=true`, for
  a service mesh that encrypts the hop inside the private network.
