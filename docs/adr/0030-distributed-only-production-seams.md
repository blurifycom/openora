# ADR-0030: Distributed-only production - in-process seams removed from the production path

**Date**: 2026-07-16
**Status**: Accepted
**Supersedes**: [ADR-0010](./0010-event-driven-broker-and-microservices.md), [ADR-0014](./0014-job-queue-and-realtime-transport-seams.md), [ADR-0016](./0016-event-envelope-and-transport-agnostic-broker.md), [ADR-0028](./0028-redis-reference-adapters-cache-rate-limiting.md) (their in-process-default decisions only - the seam interfaces, the event envelope, and the Redis/BullMQ reference drivers those ADRs introduced are unchanged).

**Superseded in part by [ADR-0069](./0069-typed-service-placement.md) (2026-12-07)**: the `SERVICE_NAME` check now applies to a process that selects a service through `createApp({ service })`, which also requires `REALTIME_NAMESPACE`; `SERVICE_MANIFEST` is no longer read.

> **Update (2026-07-25)**: [ADR-0039](./0039-tests-run-the-production-seams.md) took the next step and deleted the four in-process seam impls entirely - the "survive as test-only doubles" and "zero infra" clauses below no longer hold, and Postgres + Redis are now prerequisites for the suite. `InProcessRealtimeTransport`/`SseClientAuthorizer` remain as `createApp`'s production default. The distributed-only production decision itself is unchanged and still in force.
>
> **Update (2026-08-31)**: [ADR-0031](./0031-realtime-transport-sse-and-http-over-web-sockets.md) closed the last exception: `InProcessRealtimeTransport` is deleted and `REALTIME_TRANSPORT` joins `assertDurableSeamsBound`, auto-binding `RedisPubSubRealtimeTransport` on `REDIS_URL` with no in-process fallback. Production is now distributed-only for all five durable seams, not four; `SseClientAuthorizer` (a stateless grant-issuer, not a seam with delivery semantics) is unaffected and stays as-is.
>
> **Update (2026-10-13)**: [ADR-0045](./0045-at-least-once-event-delivery.md) changed the Redis Streams broker's delivery semantics: an entry is XACKed only when every local handler succeeded, failed entries are redelivered via `XAUTOCLAIM` and dead-lettered to `oss:dlq:<topic>` after 5 deliveries, and retention is `MINID ~ now - 7d` instead of `MAXLEN ~ 10000`. The distributed-only decision is unchanged.

## Context

Five seams shipped with an in-process default that silently doubled as the production
binding whenever an operator forgot (or didn't know) to set `REDIS_URL`/bind an
overlay: `MESSAGE_BROKER` (`InMemoryBroker`), `JOB_QUEUE` (`InProcessJobQueue`),
`CACHE` (`InProcessCache`), `RATE_LIMITER` (`InProcessRateLimiter`),
`REALTIME_TRANSPORT` (`InProcessRealtimeTransport`) + `REALTIME_CLIENT_AUTHORIZER`
(`SseClientAuthorizer`). In-process state is per-process. Under horizontal scaling
that means: domain events don't cross replicas (a subscriber on pod B never sees an
event emitted on pod A), rate limits are per-pod (N pods = N x the intended
brute-force budget), cache invalidation doesn't propagate (a stale read survives on
every other pod), and SSE fan-out is local (a message published on pod A never
reaches a client connected to pod B). Nothing stopped a multi-replica deployment
from booting on these defaults and failing this way in production, quietly.

## Decision

**Production is distributed-only.** The in-process impls leave the production code
path entirely:

- `createApp` no longer registers an in-process default for `MESSAGE_BROKER`,
  `JOB_QUEUE`, `CACHE`, or `RATE_LIMITER`. `REDIS_URL` still auto-binds the Redis
  reference drivers (`RedisCache`/`RedisRateLimiter`/`BullMqJobQueue`) exactly as
  before (ADR-0028) - that part is unchanged.
- `MESSAGE_BROKER` gains an in-core durable reference driver, `RedisStreamsBroker`,
  auto-bound on the same `REDIS_URL` as the other three. It gives every seam one
  dependency to provision rather than making a broker overlay a precondition for
  booting at all; RabbitMQ/Kafka remain overlay swaps for deployments that want them
  (Container is last-registration-wins, so an overlay simply re-provides the token).
  Each subscribed (topic, group) runs one Redis consumer-group loop on a duplicated
  connection, fans out to every local handler and XACKs once, so an event lands on
  exactly one replica per service. The consumer group defaults to `SERVICE_NAME`;
  because a group name is a durable identity (renaming it strands pending entries),
  `createApp` throws when `SERVICE_MANIFEST` is set without an explicit `SERVICE_NAME`
  rather than deriving one from the module list. The realtime key prefix is a
  separate setting, `REALTIME_NAMESPACE` (default `SERVICE_NAME`): services of one
  deployment need distinct group names but one shared prefix. A subscription that must
  run once per deployment passes `{ consumerGroup }` through `ctx.events.on`.
  At-least-once holds from group creation onward; the group is created at `$` by
  default, so a service extracted after events were already flowing does not replay
  the backlog. `RedisStreamsBrokerOptions.startId: '0'` opts into replaying whatever
  the stream still retains, accepting duplicate handler runs - core has no dedup layer,
  and `eventId` is a key consumers dedup on themselves.
- After `loadPlugins` + `configure` (so a `REDIS_URL` auto-bind or an overlay's own
  registration already won - Container is last-registration-wins), `createApp` calls
  `assertDurableSeamsBound(container)`. It throws a single actionable error listing
  every still-unbound seam among `MESSAGE_BROKER`/`JOB_QUEUE`/`CACHE`/`RATE_LIMITER`
  and how to fix it (set `REDIS_URL`, or bind an overlay). Modeled on
  `assertSealedServicesBound` (`compliance/assert.ts`), except this one runs
  unconditionally inside `createApp` itself rather than being left for a consumer to
  opt into from their own CI.
- `REALTIME_TRANSPORT` (and its `REALTIME_CLIENT_AUTHORIZER` sidekick) is
  deliberately NOT in the required list - it stays unbound and throws only on first
  use. Not every deployment serves realtime traffic, so failing boot for it
  unconditionally would be wrong.
  (Amended: the `REDIS_URL` auto-bind now also binds `REALTIME_CLIENT_AUTHORIZER` to
  `SseClientAuthorizer`, since the chat plugin resolves it at boot. It holds no per-process
  state, and an overlay still overrides it.)
- The five in-process impls survive as **test-only doubles**, relocated to a new
  `packages/core/src/testing/fakes/` and exposed via a new `@openora/core/testing`
  subpath (not the separate `@openora/testing` package - that package depends on
  `@openora/core`, and core's own unit tests need these doubles, so putting them in
  `@openora/testing` would create a `core -> testing -> core` package cycle).
  `bootTestApp` (`@openora/testing`) binds them via a `configure` callback before
  `createApp`'s durable-seam assertion runs, so the existing test suite still boots
  with zero infra.
- Kernel files that mixed a production helper with the in-process impl were split:
  `event-bus.ts` keeps `createEventBus`/`EVENT_BUS`/`EventBus`, `InMemoryBroker`
  moved out; `rate-limiter.ts` keeps `assertRateLimit`/`makeRateLimitError`,
  `InProcessRateLimiter` moved out; `cache.ts` keeps `cached`/`invalidate`,
  `InProcessCache` moved out. `job-queue.ts`, `realtime-transport.ts`, and
  `realtime-authorizer.ts` moved out whole (impl-only files).
- `EventBus.emit()`'s publish call is now wrapped:
  `void Promise.resolve(broker.publish(envelope)).catch(...)` - so a rejection from
  a real async durable-broker publish is logged instead of becoming an unhandled
  promise rejection (the synchronous in-process broker never rejected, so this
  path was previously untested against a real async driver).

## Consequences

**Positive:** a misconfigured multi-replica deployment fails fast and loudly at
boot, with an actionable message, instead of silently corrupting rate limits/cache/
events in production. The test suite is unaffected (zero infra, same 543 unit
tests, now plus a dedicated `create-app` boot test proving both the failure and
the success path).

**Negative / trade-offs:**

- **Single-node zero-dependency production deploy is gone.** Every deployment now
  needs Redis (`REDIS_URL`) before `createApp` will finish booting.
- **Redis is a single point of failure for four seams at once.** Cache, rate limiter,
  job queue and broker all ride one dependency, so a Redis outage degrades everything
  rather than one capability. Accepted: it is the dependency an operator is most
  likely to already run well, and each seam stays independently swappable.
- **Redis Streams is a weaker broker than RabbitMQ/Kafka.** No partitioning (so
  `orderingKey` is not honoured), retention is bounded by `STREAM_MAXLEN`, and there
  is no dead-letter queue - a handler that throws is logged and the entry XACKed
  anyway. A deployment needing any of those swaps in a broker overlay.
- A realtime-vendor overlay (Ably/GetStream) is similarly required for any
  deployment that actually serves realtime traffic (chat, live odds), though
  `createApp` itself doesn't gate boot on it.

## References

- ADR-0010 - original broker seam + in-process default (superseded here).
- ADR-0014 - `JOB_QUEUE`/`REALTIME_TRANSPORT` seams + in-process defaults (superseded here).
- ADR-0016 - event envelope + transport-agnostic broker interface (envelope/interface unchanged; the in-process-default framing is superseded).
- ADR-0028 - Redis reference adapters + `REDIS_URL` auto-bind (auto-bind behavior unchanged; the in-process-fallback framing is superseded).
- ADR-0025 - single-core-package layout (`@openora/core/testing` follows the same subpath pattern as `@openora/core/compliance/sealed`).
