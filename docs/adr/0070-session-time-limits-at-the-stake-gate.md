# ADR-0070: Enforce session time limits at the stake gate

**Date**: 2026-12-10
**Status**: Accepted
**Amends**: [ADR-0057](./0057-ledger-owned-limits-projection.md) and
[ADR-0069](./0069-loss-limits-at-the-stake-gate.md) (session limits only raise a review flag).

## Context

A player or staff member can set a session time limit in minutes. Until now it only raised the
`session_time` monitoring flag: nothing stopped play when the time ran out. Responsible-gambling
rules treat a player's own session limit as binding, the same as a money limit.

A player's identity session lasts days by default (`auto_logout_duration`), and a player may hold
several at once. Counting from the oldest active session would lock a player out for days after a
single long-lived sign-in, and counting live play time would need a heartbeat no product sends.

## Decision

**A session starts at the player's latest active sign-in.** Compliance reads the newest
`session.createdAt` that has not expired, next to the player's session limit, and publishes both in
the `compliance.rg_limits.changed` snapshot as `session: { limitId, minutes, startedAt }`. A player
with no active session publishes `startedAt: null`.

**The wallet owns the gate.** It projects the snapshot's session into `ledger_session_limit` (one row
per player) in the same write as `ledger_user_limit`, and `checkWager` refuses a stake once the
minutes since `startedAt`, read from the database clock, reach the limit. The refusal keeps the
existing shape: reason `wager_limit_exceeded` with `data.limitType: 'session'`,
`data.period: 'session'`, the limit and the elapsed time in whole minutes and `currency: null`. It
is checked before wager and loss rows, so a player out of time sees that reason first. Deposits,
wins, payouts and settlement are never refused by it.

**A new sign-in starts a new session.** Compliance re-publishes on `identity.user.login` for a player
who holds a session limit, so the next stake counts from the new sign-in. Sign-outs, revoked and
expired sessions reach the projection through the `rg-monitor` tick, which now re-projects every
player with a session limit, not only those whose limits changed recently.

**Changes follow the other limits.** Lowering a session limit applies at once; raising or removing
it waits for the cooldown, since `isWeakening` already compares minutes. A limit set by staff sits
in the same slot and applies the same way.

## Consequences

- A player who reaches the limit cannot stake until they sign in again. Clients tell the reason
  apart by `data.limitType`, as with loss limits.
- After a sign-out, a session revoked by staff or one that expired, the gate may keep counting from
  the old sign-in for up to one `rg-monitor` tick. It never counts from a later time than the real
  one, so it can only refuse sooner, never later.
- Every `rg-monitor` tick now re-projects all players with a session limit. That set is small next
  to the player base; batching follows the existing heal pass.
- An older wallet ignores the new snapshot field, so the order of a split upgrade does not matter.
  Existing session limits bind once the boot backfill or the next `rg-monitor` tick projects them.
