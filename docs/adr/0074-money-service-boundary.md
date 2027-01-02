# ADR-0074: Money Service Boundary

**Date**: 2027-01-02
**Status**: Accepted. The boundary was chosen on 2026-11-15, before the ADRs below that build on it, and is recorded here later.
**Relates to**: [ADR-0057](./0057-ledger-owned-limits-projection.md) (limits projection), [ADR-0066](./0066-ledger-projection-block-first-and-heartbeat.md) (block first and heartbeat), [ADR-0067](./0067-money-ports-over-the-internal-api.md) (money ports over the internal API), [ADR-0071](./0071-typed-service-placement.md) (service placement).

## Context

ADR-0067 lets the money modules run in a service of their own and says how the platform service reaches them. It gives the one-transaction reason in passing, but not the alternatives rejected, why payments are not a separate service, or why responsible-gambling limits stay outside. Each of these looks like a natural next split.

## Decision

**One money service.** The wallet, bonus, gamification, game rounds, sportsbook and exchange rates run, fail and deploy together. `MONEY_MODULE_IDS` in `packages/core/src/contracts/adapters/money-remote.ts` is the list. The game catalogue moves with the rounds until it is split into a module of its own (ADR-0067).

**One database and one transaction per bet.** The stake, its round and its bonus wagering commit or roll back together. There is no saga between the wallet and bonus.

**Payments stay inside money.** Deposits, withdrawals and custody belong to the wallet module. They become a service only when an operator needs our payments without our wallet.

**Responsible-gambling limits and eligibility stay with the player account.** An operator that keeps its own player account system keeps its limits there too. Money enforces from a versioned copy it owns (ADR-0057, ADR-0066).

### Alternatives considered

- Separate wallet and bonus services with a saga between them. A crash between two steps leaves a stake without its bonus wagering, and every bet pays for the extra hop.
- A payments service now. It adds a network call between a deposit and its ledger row before any operator asks for the split.
- Limits owned by money. An operator with its own player account system would have to give up its limits or keep them twice.
- A call to the player account service on every bet. Each bet would wait on that service and stop when it is down.

## Consequences

**Positive:**

- A bet needs no compensation step: it happened in full or not at all.
- An outage in chat, content or identity does not split a money movement in two.

**Negative / trade-offs:**

- The money modules cannot be deployed or scaled apart from each other.
- The copy of the limits can be stale. ADR-0066 bounds that: once `MONEY_PORTS_CALLERS` is set on the money service, it refuses stakes and deposits when the copy is too old.

**Neutral:**

- Running the money modules in the same process as the rest stays supported.
