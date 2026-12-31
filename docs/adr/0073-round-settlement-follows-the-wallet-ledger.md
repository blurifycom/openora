# ADR-0073: Round Settlement Follows the Wallet Ledger

**Date**: 2026-12-30
**Status**: Accepted

## Context

One round can hold several stakes. The bonus engine keeps an entry only for a stake a bonus takes part in: a stake placed with no active bonus, or one that touches no bonus-related funds and makes no wagering progress, leaves none. Settlement read those entries as the whole round. So a refund was cut to the stakes the engine knew, a win went only to them, and a win with none of them outstanding paid nobody. The command was stored as processed, so a retry repaired nothing.

## Decision

**The wallet ledger says what the round holds.** The wallet records every stake and every reversal, so it passes the round's totals to the bonus engine with each win and reversal. What the round has outstanding beyond the engine's own entries is the player's own cash, and it takes part in the split as one more share. No table or column is added.

**A win is split over every outstanding stake**, pro rata to the funds that paid for each, own cash included. When every stake was already returned, the win goes to the funds that first staked the round, in the same proportions.

**A refund returns the funds of the bet it reverses.**

- A refund that names its bet returns that bet's funds. A partial one returns them pro rata.
- A refund that names no bet takes the oldest bet of the same amount that no refund has named and whose funds are all still outstanding. Each earlier refund that named none has used up one bet of its amount and its funds that was placed before it, so a second refund takes another bet. It is matched on its exact funds.
- The round's bets and refunds of every amount are replayed in order. A bet whose funds were no longer all outstanding after some refund is used up for good, and cash staked later does not open it again.
- With no such bet, it is split pro rata over everything outstanding.
- What the chosen bet's funds no longer cover comes from the rest of the round. The amount is always paid in full; over what is outstanding, the wallet refuses it and nothing moves.

**A closed bonus keeps its own rule.** The bonus part of a win or refund is paid as cash when the bonus was completed, and forfeited when it closed any other way. A refund now also records what it returned on the closed bonus, so a second refund in that round does not count it again. Next to it there is always a forfeit or convert entry, at zero when no bonus was returned: that pair, not a time, says the refund ran after the bonus closed.

**Entries name their ledger row.** Each stake, win and reversal entry stores the wallet row it belongs to, in a column that existed unused. That is how a refund finds the funds of its bet. The bonus wagering port therefore requires that row's id on every stake, win and refund, and the round's totals from the wallet ledger on every win and refund. A refund also gives the bet it returns, or says it names none and gives every bet and refund of the round. The engine orders them by time itself. It has no mode without a ledger: a bonus move the wallet did not record would make the two disagree on what is outstanding, and the gap would be paid as cash.

**Rounds with entries from before this change are out of scope.** No production environment runs this yet, so settlement does not match or rebuild entries that name no ledger row. A win or refund there is still paid in full, but its split between cash and bonus can be off.

## Consequences

**Positive:**

- The amount paid, held as bonus or recorded as forfeited always equals the amount the provider asked for.

**Negative / trade-offs:**

- Each win and reversal with bonus wagering on reads the round's rows in the wallet ledger once more, through the round index. A reversal also reads the round's bonus entries row by row, and one that names no bet reads its bets and refunds too, so it costs more in a round with many of them.
- Refunds and wins paid short before this change are not repaired. An operator finds them as credits whose real part is below the amount with no bonus entry to explain the rest.
- A bet and a refund are ordered by the start of their transaction. When one transaction refunds a bet and then places another of the same amount in the same round, or two transactions overlap, a later refund that names no bet can return the funds of the wrong one. The casino ledger API always names the bet it refunds. The sportsbook does too, except for a void that also returns collected debt, and that one runs in a transaction of its own. So this mostly concerns a consumer that credits refunds through the wallet port. Such a caller should name the bet.

**Neutral:**

- Code that calls the bonus wagering port directly, not through the wallet, no longer compiles until it passes the ledger row id, the round totals and, for a refund, the named bet or the round's bets and refunds. The wallet port is the simpler way: it records the row and passes them all.
- The history of a closed bonus can gain entries that move no bonus balance, some of them for zero.
- The max-bet rule is unchanged: a stake refunded while its bonus was live leaves the round's total, and one refunded after its bonus closed still counts. The total itself can be higher than before. A refund of own cash no longer takes the bonus stake off it, so a next bet that used to pass can now be refused.
- Wagering progress is still taken back pro rata to the stake returned, per ADR-0063.
