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

**Entries name their ledger row.** Each stake, win and reversal entry stores the wallet row it belongs to, in a column that existed unused. An older entry without it is matched by the time both rows share, since one transaction writes them. That covers an older stake, and the forfeit an older refund left on a closed bonus.

**What an older refund left out is worked out again.** Before this change a refund on a closed bonus recorded only the forfeited part, or nothing when the bonus was completed. Its split followed a fixed rule: pro rata over all that the entries showed outstanding at that time. Settlement repeats that rule and counts the missing part as returned, up to what the closed bonus still had outstanding. After each older refund the funds outstanding must add up to what the wallet had outstanding at that moment. When they add up to more, the excess comes off the funds of the bet the refund named, then own cash, then the cash other bonuses have outstanding, then whatever is left. So a stake placed after such a refund starts with its own funds alone. Refunds that ran in one transaction are worked out together, since they share one time. When this lowers what an open bonus has outstanding, its wagering progress from the round is lowered too, to what the remaining stake can have earned. Nothing is written back to the old entries.

## Consequences

**Positive:**

- The amount paid, held as bonus or recorded as forfeited always equals the amount the provider asked for.
- A round open at deploy settles by the new rules, because the ledger already holds its stakes.

**Negative / trade-offs:**

- Each win and reversal with bonus wagering on reads the round's rows in the wallet ledger once more, through the round index. A reversal also reads the round's bonus entries row by row, and one that names no bet reads its bets too, so it costs more in a round with many of them.
- Refunds and wins paid short before this change are not repaired. An operator finds them as credits whose real part is below the amount with no bonus entry to explain the rest.
- A round open at deploy keeps what older refunds already paid, even where the old rule took it from the wrong stake. The excess is then taken off the other funds in a fixed order, which is a best reconstruction: the old entries do not say whose funds they were.
- A bet and a refund are ordered by the start of their transaction. When one transaction refunds a bet and then places another of the same amount in the same round, or two transactions overlap, a later refund that names no bet can return the funds of the wrong one. The casino ledger API always names the bet it refunds. The sportsbook does too, except for a void that also returns collected debt, and that one runs in a transaction of its own. So this mostly concerns a consumer that credits refunds through the wallet port. Such a caller should name the bet.
- Closing a round without a win or refund does not read the wallet's round, so it still counts wagering progress an older refund should have taken back, as before.
- Older entries are matched by time alone. If one transaction placed two bets, or paid a win and a refund, in the same round before deploy, a later credit there can be split between cash and bonus differently.

**Neutral:**

- The history of a closed bonus can gain entries that move no bonus balance, some of them for zero. In a round with a stake from before this change, a refund leaves a zero reversal on each such bonus it returned nothing to. That entry shows that the refund is recorded in full.
- The max-bet rule is unchanged: a stake refunded while its bonus was live leaves the round's total, and one refunded after its bonus closed still counts. The total itself can be higher than before. A refund of own cash no longer takes the bonus stake off it, so a next bet that used to pass can now be refused.
- Wagering progress is still taken back pro rata to the stake returned, per ADR-0063.
