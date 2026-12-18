# ADR-0069: Enforce loss limits at the stake gate

**Date**: 2026-12-09
**Status**: Accepted
**Amends**: [ADR-0036](./0036-rg-limit-enforcement-and-cooldown.md),
[ADR-0046](./0046-sportsbook-ledger-port.md) and
[ADR-0057](./0057-ledger-owned-limits-projection.md) (loss limits stay unenforced).

## Context

A player can set a daily, weekly or monthly loss limit. Until now it only raised the 80%
`limit_threshold` review flag: nothing refused a stake because of it, so a player who set a 50/day
loss limit could lose far more the same day. Deposit and wager limits have refused at the gate
since ADR-0036, and the wallet has owned that gate over `ledger_user_limit` since ADR-0057.

ADR-0046 kept loss unenforced because the number was incomplete when a stake was taken: an open
bet's outcome is unknown for days, and reversals move the number afterwards. That reason no longer
holds. Since ADR-0046 the wallet ledger records every product's wins and win reversals, and
`spendFor` nets a round's legs through `LOSS_LEGS`, so the gate can compute the loss from its own
ledger inside the transaction that takes the stake. What stays unknown is only whether an open
stake will win, and the gate can decide that side conservatively.

The alternatives were a new refusal reason for loss, which would break every client that switches
on the reason today, and enforcing only settled rounds, which lets a player stake past the limit
while their bets are open.

## Decision

**A new stake is refused when it would take the loss for the period past the limit.**
`GATED_LIMIT_TYPES` gains `loss`, so compliance projects loss limits into `ledger_user_limit` and
`compliance.rg_limits.changed` carries them. `checkWager` reads the wager and loss rows together,
takes every scanned slot's advisory lock in one call, and checks wager rows before loss rows. A
stake that reaches the limit exactly is allowed; one cent past it is refused.

**An unsettled stake counts as lost until its win is credited.** The number may over-count, never
under-count. A settled win in the same round frees it, a `win_reversal` raises it again, and an
open sportsbook bet counts as lost from its reserve.

**The edges of `spendFor` stay as they are.** Loss is floored at 0 per currency, so winnings never
create headroom, and one currency's winnings never offset another's losses. A win without an
external round id never offsets a stake. A round opened before the window gets no offset from a
win credited inside it.

**Only a new stake is gated.** Wins, payouts, bet and win reversals, correction debits, sportsbook
confirm, settle, cancel and reopen, and the replay of an accepted bet are never refused.

**A loss limit fails closed like the others.** A loss row with no currency, a row that fails the
snapshot contract, or a limit currency without a rate refuses every stake. A currency whose spend
in the window is 0 adds nothing to the spend and needs no rate for it; a stake in that currency still does.

**The refusal keeps the wager reason.** It is `wager_limit_exceeded` with `data.limitType: 'loss'`,
and when both limits refuse it reports the wager one. Clients that tell the two apart read
`data.limitType`. The reference currency a deposit or adjustment records ignores loss rows: it
stays the deposit limit's currency, else the wager limit's, else the default.

## Consequences

- A player stops at their loss limit on every product, not only on a dashboard flag.
- A player with open bets can be refused while those bets would end up winning. That is the price
  of never letting an incomplete number allow a stake.
- Existing loss limits bind once compliance's boot `backfillRgLimits` or the next `rg_limits_drift`
  pass re-projects them. There is no seed migration and no feature flag.
- Upgrade order on a split deployment: when the wallet and compliance run as separate services,
  upgrade the wallet service before compliance. An old wallet rejects a snapshot that contains a
  loss row. On the synchronous remote write (`writeFromRemote`) every limit change of a player
  who holds a loss limit, a protective lowering included, fails until the wallet is upgraded. On
  the event path the old wallet drops the whole snapshot, every other limit in it included, until
  the boot backfill or the drift cron heals it after the upgrade. Monolith replicas on mixed
  versions may strip and re-add loss rows until all run this release.
- A legacy loss limit stored without a currency now refuses every stake until an admin sets one;
  the boot backfill already warns about such rows.
