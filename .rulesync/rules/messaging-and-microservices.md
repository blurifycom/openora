---
root: false
targets:
  - '*'
description: Messaging seams - channel choice and operational safety for events, jobs, realtime, and outbox.
# Scoped to where async seams are used: services (emit/enqueue), plugins (subscribe/
# provide/workers), adapters, module contracts (eventIterator SSE routes) + the core
# contracts zone (event schemas, seam ports), module-root port impls (admin-*.ts),
# the engine, and overlays - not react/schema-only edits.
globs:
  - 'packages/**/service/**'
  - 'packages/**/plugin.ts'
  - 'packages/**/plugins/**'
  - 'packages/**/adapters/**'
  - 'packages/**/contract/**'
  - 'packages/core/src/contracts/**'
  - 'packages/core/src/**/admin-*.ts'
  - 'packages/core/src/server/**'
  - 'packages/testing/**'
  - 'extensions/**'
  - 'tools/create/**'
---

# Messaging and microservices-readiness

Use the seams and contracts in code; this rule owns channel selection and the safety limits that affect a design.

| Need                                        | Channel                                          |
| ------------------------------------------- | ------------------------------------------------ |
| An answer or mutation now, including money  | Synchronous command port                         |
| A fact happened and others may react        | Domain event via `EventBus`                      |
| Durable, retryable, or scheduled work later | `JOB_QUEUE`                                      |
| Server-to-client push                       | `REALTIME_TRANSPORT` with an SSE `eventIterator` |

- Handlers and jobs are at-least-once: they must be idempotent. Money-adjacent work needs a durable database guard, not only an event ID or idempotency key.
- Money and any needed-now answer never travel over events. Use a synchronous, transactional command port.
- An event reporting a committed change on a money, compliance, KYC, RG or account-status path uses `emitInTransaction(tx, ...)` inside the same transaction (the outbox is always on). `emit()` is best-effort and only for informational, catalog and cache-invalidation events. Both throw on an invalid payload.
- A throwing handler is redelivered and dead-lettered to `oss:dlq:<topic>` after 5 deliveries (ADR-0045); plugin handlers are deduped per consumer via `processed_events`, a bare `bus.on` without a `consumer` is not, so pass one.
- Handlers of a topic run in separate lanes (ADR-0073). Each gets its events one at a time in order; pass `orderBy` with a payload field to let events of different keys overlap, up to ten. Order holds within one process, never across replicas or redeliveries.
- Handlers of a topic share the acknowledgement, so a handler slower than the arrival rate still slows the topic: enqueue a job for slow work.
- The shipped Redis Streams and BullMQ drivers do not honor `orderingKey`; use an overlay when strict ordering is required.
- A realtime message is a fire-and-forget change signal the client refetches, never the state itself: one published while nobody is subscribed is lost.
- Consumer groups (`SERVICE_NAME`, `consumerGroup`), `REALTIME_NAMESPACE`, service placement (`defineServices`) and routeless modules, `JOB_WORKERS`, `chat-remote`, the account reader, the remote session resolver and the remote admin security policy are owned by `docs/standards/deployment-topology.md`. Read it before changing how a process selects modules, queues or groups, or how a port reaches another service.
