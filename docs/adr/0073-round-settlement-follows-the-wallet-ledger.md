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
- A refund that names no bet takes the oldest bet of the same amount that no refund has named and whose funds are all still outstanding.
- With no such bet, it is split pro rata over everything outstanding.
- What the chosen bet's funds no longer cover comes from the rest of the round. The amount is always paid in full; over what is outstanding, the wallet refuses it and nothing moves.

**A closed bonus keeps its own rule.** The bonus part of a win or refund is forfeited when the bonus was forfeited or expired, and paid as cash when it was completed. A refund now also records what it returned on the closed bonus, so a second refund in that round does not count it again.

**Entries name their ledger row.** Each stake, win and reversal entry stores the wallet row it belongs to, in a column that existed unused. An older stake entry without it is matched by the time both rows share, since one transaction writes them.

## Consequences

**Positive:**

- The amount paid, held as bonus or recorded as forfeited always equals the amount the provider asked for.
- A round open at deploy settles by the new rules, because the ledger already holds its stakes.

**Negative / trade-offs:**

- Each win and reversal with bonus wagering on reads the round's rows in the wallet ledger once more, through the round index.
- Refunds and wins paid short before this change are not repaired. An operator finds them as credits whose real part is below the amount with no bonus entry to explain the rest.
- In a round open at deploy, a refund made earlier on an already closed bonus left no entry, so the split of a later credit in that round can lean to the bonus. The total stays right.

**Neutral:**

- The history of a closed bonus can gain entries that move no bonus balance.
- Wagering progress is still taken back pro rata to the stake returned, per ADR-0063.
