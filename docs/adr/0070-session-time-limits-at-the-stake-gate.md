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
`rg_limit_version` keeps `session_started_at` and `session_ends_at`. Every `RgLimitsPublisher.publish`
sets the start to the newest `session.createdAt` whose `expiresAt` has not passed and the end to the
latest such `expiresAt`, or both to `null` when the player holds no session limit or no active
sign-in. They change only inside a publish, so every change comes with a
version bump and reading the snapshot again gives the same answer until the next publish; the
reconciliation compare never sees a moved start under an unchanged version. The
`compliance.rg_limits.changed` snapshot carries them as `session: { limitId, minutes, startedAt, endsAt }`.
With two session limit rows for one player, the one with fewer minutes binds in every read.
`startedAt: null` means the player holds a session limit but no active sign-in.

**The wallet owns the gate.** It projects the snapshot's session into `ledger_session_limit` (one row
per player) in the same write as `ledger_user_limit`, and `checkWager` refuses a stake once the
minutes since `startedAt` reach the limit. The time is `clock_timestamp()`, read once after the stake
holds its limit slot locks, not the transaction's `now()`: a stake that waited on a lock across the
limit is judged at the moment it may move money. The wager and loss windows use the same reading.
A `startedAt` of `null`, or an `endsAt` that has passed, refuses as if the time were up, so a game
left open after sign-out, or after the last sign-in expired, stops taking stakes. A snapshot without the `session` field leaves the held row as it
is; only an explicit `null` deletes it. The refusal keeps the existing shape: reason
`wager_limit_exceeded` with `data.limitType: 'session'`, `data.period: 'session'`, the limit and
the elapsed time in whole minutes and `currency: null`. It is checked before wager and loss rows, so a player out of time sees that reason first. Deposits,
wins, payouts and settlement are never refused by it.

**A new sign-in starts a new session.** Compliance re-publishes on
`identity.authentication.succeeded`, which every completed sign-in emits (password, social, email
verification, phone, and a two-factor step that finishes a sign-in), for a player who holds a
session limit.

**Identity ends a sign-in and re-publishes in one transaction.** The wallet can run on a database
of its own (ADR-0067), so the gate cannot read identity's `session` table at stake time. Instead,
compliance binds the sealed `SESSION_LIMIT_CLOCK` port and identity calls `signInsEnded(tx, userId)`
in the transaction that ends a player's sessions: the player's sign-out, revoking one session or all
of them, the sign-in enforcement revoke, the password-reset sweep and the idle expiry. The call
re-publishes the player's limits, which writes the ledger in that transaction (block-first, as every
tightening publish does), the same shape as the eligibility projection in ADR-0056. It takes the
player's version advisory lock, the one `publish` takes, before it reads whether the player holds a
session limit, so a sign-out racing a new limit is never skipped, even the player's first limit,
before any `rg_limit_version` row exists. Sign-out expires the session row in that transaction before
better-auth deletes it. When the re-publish fails (a remote ledger that cannot be reached), it rolls
back to a savepoint, compliance logs it and emits the outboxed `compliance.rg_limits.repair_requested`
in the same transaction, and the session still ends: a sign-out or a staff revoke never waits on the
ledger. Identity lists the port in
`controlPorts` (`boundBy: 'compliance'`, `routesOnly`), so a split that serves identity's routes
without it refuses to boot.

**The heal repairs what no transaction reached.** The `rg-monitor` heal, every minute, walks the
players whose recorded start is not `null` (a partial index on `rg_limit_version`, in key order, a
page at a time) and re-publishes each one whose latest active sign-in or latest expiry differs from
the recorded one: a session ended outside the paths above, and a session refresh that moved
`expiresAt` later, which it records only once the recorded end is less than a day away, so a daily
refresh does not bump the version every day. It then walks the session-limit holders with no
recorded start who hold an active sign-in of any age (a partial index on `user_limit`, a page at a
time in user key order), which picks up a sign-in whose re-publish was lost. A
player whose re-publish fails is logged and skipped, not the rest of the page. The boot backfill
does the same for every player with a session limit.
`publish` takes the player's version advisory lock before it reads the latest sign-in, so a
re-publish that waited on a concurrent one never records an older start.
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
  which needs no identity session, is refused as soon as the sign-out or revoke commits, and once
  the last sign-in's `expiresAt` passes, with no heal in between.
- A session ended outside the identity paths above (a sign-in refused after its session was
  created, or a row deleted by a script) reaches the gate on the next heal tick, up to a minute.
  A renewed expiry is recorded within the last day before the recorded end; if the heal is down
  past that end, the gate refuses until it runs, which fails closed.
- A sign-out, revoke or idle expiry writes the ledger. When that write fails, the session still
  ends and the gate counts from the old sign-in until the repair or the next heal lands.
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
