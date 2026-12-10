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

**A session starts at the player's latest active sign-in, recorded by compliance.**
`rg_limit_version` keeps `session_started_at`. Every `RgLimitsPublisher.publish` sets it to the
newest `session.createdAt` whose `expiresAt` has not passed, or to `null` when the player holds no
session limit or no active sign-in. It changes only inside a publish, so every change comes with a
version bump and reading the snapshot again gives the same answer until the next publish; the
reconciliation compare never sees a moved start under an unchanged version. The
`compliance.rg_limits.changed` snapshot carries it as `session: { limitId, minutes, startedAt }`.
With two session limit rows for one player, the one with fewer minutes binds in every read.
`startedAt: null` means the player holds a session limit but no active sign-in.

**The wallet owns the gate.** It projects the snapshot's session into `ledger_session_limit` (one row
per player) in the same write as `ledger_user_limit`, and `checkWager` refuses a stake once the
minutes since `startedAt`, read from the database clock, reach the limit. A `startedAt` of `null`
refuses as if the time were up, so a game left open after sign-out stops taking stakes. A snapshot without the `session` field leaves the held row as it
is; only an explicit `null` deletes it. The refusal keeps the existing shape: reason
`wager_limit_exceeded` with `data.limitType: 'session'`, `data.period: 'session'`, the limit and
the elapsed time in whole minutes and `currency: null`. It is checked before wager and loss rows, so a player out of time sees that reason first. Deposits,
wins, payouts and settlement are never refused by it.

**A new sign-in starts a new session; a sign-out ends it.** Compliance re-publishes on
`identity.authentication.succeeded`, which every completed sign-in emits (password, social, email
verification, phone, and a two-factor step that finishes a sign-in), for a player who holds a
session limit. The `rg-monitor` heal, every minute, walks the players whose recorded start is not
`null` (a partial index on `rg_limit_version`, in key order, a page at a time) and re-publishes each
one whose latest active sign-in differs from the recorded one, which picks up a sign-out, a revoked
session and an expired one. It then walks the session-limit holders who signed in during the last
ten minutes (`session_created_at_idx`, a page at a time), which picks up a sign-in whose re-publish
was lost while the recorded start is `null`. A player whose re-publish fails is logged and skipped,
not the rest of the page. The boot backfill does the same for every player with a session limit.
`publish` takes the `rg_limit_version` row lock before it reads the latest sign-in, so a re-publish
that waited on a concurrent one never records an older start.
The `session_time` monitoring flag reads the same recorded start as the gate, through
`readSessionClocks`.

**Changes follow the other limits.** Lowering a session limit applies at once; raising or removing
it waits for the cooldown, since `isWeakening` already compares minutes. A limit set by staff sits
in the same slot and applies the same way.

## Consequences

- A player who reaches the limit cannot stake until they sign in again. Clients tell the reason
  apart by `data.limitType`, as with loss limits.
- A new sign-in starts a new session at once. No break is enforced between sessions: a player can
  keep playing by signing out and in again. This is a recorded product decision, not an oversight.
- A player with a session limit and no active sign-in cannot stake. A provider `bet` callback,
  which needs no identity session, is refused once the heal has seen the sign-out or the expiry.
  Between the sign-out and that heal, up to a minute, the gate still counts from the old sign-in.
- The sign-in re-publish runs on a best-effort event, handled after the sign-in commits. Until it
  lands, a player who just signed in is refused on the old start, or as signed out; if the event
  is lost, until the next heal tick, up to a minute. This fails closed.
- Setting a first limit, or lowering one, during a sign-in already older than the new limit refuses
  the next stake at once.
- An idle session that identity has not yet ended counts as active until it expires or is touched.
- During a rolling upgrade, an older compliance publishes no `session` field and a newer wallet
  keeps the row it holds, and does not report it as drift; only an explicit `null` deletes it. An
  older wallet ignores the field. Existing session limits bind once the boot backfill records the
  latest active sign-in and projects them.
