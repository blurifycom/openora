# ADR-0073: Handler Lanes Inside One Consumer Group

**Date**: 2026-12-23
**Status**: Accepted
**Amends**: [ADR-0045](./0045-at-least-once-event-delivery.md) (how a delivered entry reaches its handlers).

## Context

`RedisStreamsBroker` reads one consumer group per (topic, service). It handed entries to the handlers of a topic one entry at a time and one handler after another, so a handler waiting on a mail provider delayed the payout signal registered behind it, and every later event of the topic.

A failed entry stays pending for the whole group. The handlers that succeeded are skipped on redelivery through `processed_events`, except those subscribed without a `consumer` id. Agent trigger listeners were subscribed that way, so one failing handler re-ran all of them.

The full fix is a consumer group per handler. It is not safe as a single step:

- While old and new replicas overlap, the old group keeps reading. Every event of that window reaches a handler twice, from both groups, and the check-then-record dedupe does not close the race between them.
- A rollback resumes the old group where the upgrade left it, and replays everything published since to every handler. Subscriptions without a `consumer` id have nothing to skip it with.
- A blocking read serves one group, so each handler needs its own Redis connection. That multiplies the connections of every replica.

## Decision

The consumer group, its name, its position and its pending entries stay as they are. What changes is the dispatch inside a process, in `HandlerLanes`:

- **A lane per handler.** Each handler has its own queue of entries. A slow or failing handler no longer delays another handler of the topic.
- **In order by default.** A handler still receives its entries one at a time, in stream order. No event carries an `orderingKey` today, so the broker cannot tell which handlers tolerate overlap.
- **`orderBy` opts in to overlap.** A subscription names a payload field. Entries with the same value stay in order and entries with different values may overlap. Entries without the field share one lane.
- **Ten entries in flight.** A consumer loop holds at most ten unacknowledged entries, the size of the batch it read before. This bounds the overlap, and keeps the time an entry waits behind a slow handler within the reclaim window it had.
- **An entry is acknowledged when every handler succeeded,** as before. The process skips a reclaimed entry it is still working on.
- **Trigger listeners get a `consumer` id,** so a redelivery skips the ones that succeeded.
- **Shutdown** lets running handlers finish and acknowledges their entries. Entries that were waiting stay pending for the next process.

The wallet's `wallet.balance.changed` signal and the compliance handlers that ask for a responsible-gambling evaluation opt in by `userId`. They only publish a signal or enqueue a job that is serialized per player.

## Rollout and rollback

Deploy as usual, rolling or not. Old and new replicas compete in the same group, so an event reaches one of them. Entries the old version left pending are reclaimed after 60 seconds, and nothing it finished is replayed. No migration, setting or Redis command is needed.

Roll back by deploying the previous version. The group position and pending entries mean the same to both. An entry whose trigger listeners already ran may run them again once, as it did before this change.

## Consequences

**Positive:**

- A slow handler delays the others only once ten entries wait for it, not from the first one.
- Event handlers of one entry run at the same time, so an entry takes as long as its slowest handler.

**Negative / trade-offs:**

- Handlers still share the acknowledgement. A handler that is slower than the arrival rate fills the ten entries, and from then on the topic moves at its pace. One that never returns stops the topic in that process.
- A process may use one database connection per busy handler, where it used one per busy topic. Watch the pool when adding handlers to a hot topic.
- Order holds within a process, not across replicas or redeliveries. It never did. A handler that needs more keeps a version guard in the database.
- A handler that runs for minutes uses up redelivery attempts while it runs, because the process reclaims its own entry.

## What is left

A consumer group per handler, for a topic where the shared acknowledgement hurts. It needs, in this order:

1. A durable `consumer` id on every subscription, and a claim in `processed_events` that two concurrent deliveries cannot both pass.
2. New groups created at the old group's last delivered id, with the old group kept to drain its pending entries and closed to new reads.
3. A release in which every replica understands both layouts, before the one that switches.
4. A documented rollback that moves the old group's position forward to where the handler groups stand.
5. A connection budget per replica.

Until then, move slow work off the event path: enqueue a job from the handler.
