# Gamification

Account levels: a ladder of ranks a player climbs by wagering, and the rewards each rank pays.

`docs/catalog.json` is the exhaustive list of this module's tables, routes and events. This file
does not repeat it.

## What this module owns

- **The ladder.** An ordered set of ranks, each with the wagering it requires, a rakeback
  percentage, and up to four reward amounts: one for reaching the rank, and one each for the day,
  the week and the month. What the ranks are called, how many there are and what they cost is the
  operator's pricing, so the platform ships none of it - an operator seeds its own and edits it in
  the backoffice from there on.
- **The counter.** How much each player has wagered, in one currency, for as long as they have
  played. It is what decides their rank.
- **What a rank owes.** A record of every reward earned but not yet paid, and the jobs that pay
  them.

It does not own the money. Every reward is credited by the bonus module through its grant port,
so a rank bonus is the same object as a deposit bonus and lives by the same rules, except that it
holds no withdrawal lock unless its terms ask for one (see the [wallet page](./wallet.md)).
When the player's bonus slot in that currency is taken (`promo.bonus.grantConcurrency`), a reward
is created pending and wagers nothing until the player activates it.

## Rank is a function of wagering, in one currency, forever

A rank ladder needs a single yardstick, because players bet in many currencies. The ladder names
the one it is priced in, and a bet in anything else is converted into it **at the rate of the
moment the bet was placed, and never converted again**. A stored counter is therefore a
statement about the past: this is what the player wagered, measured at the rates that applied
while they were wagering.

The alternative - storing each currency and converting on read - would let a rank move with the
market. A player who reached a rank on Monday would fall out of it on Tuesday because a coin
dropped. **A rank never decreases**, and that rule only survives if the counter is settled at bet
time.

A bet whose currency has no rate available is not counted at all. It is logged with its amount so
it can be found later, and the bet itself is never rolled back for it: refusing a player's bet
because a rate provider is slow would be a worse failure than undercounting their progress.

What counts toward a rank is the raw stake, not what a bonus engine weighted it at. Weighting
belongs to a bonus a player happens to hold; a player's standing must not depend on which bonus
they are carrying. `promo.ranks.progressBasis` in platform config sets how much of that stake
counts: `total`, the default, counts all of it, bonus-funded part included, and `real` counts only
the own-money part, toward lifetime and period wagered alike. The periodic margin is the same under
both. Which products count - casino, live casino, sportsbook - is the operator's setting.

Rakeback and the rank challenge each have a product list of their own, and a new ladder's lists
leave sportsbook out until the operator adds it. Rakeback pays only on a stake both the rank's
list and the rakeback list admit. The rank challenge does not need the ladder's settings row:
without one it counts the default list. Every product list - the rank's, rakeback's, the rank
challenge's and the streak's - names its products, and a save with an empty list, a repeated
product or an unknown one is refused. An empty list used to count every product, so a list saved
empty before that rule was given all four on upgrade and keeps counting what it did. An instance
still on the previous release can save an empty list during a rolling upgrade, so a stored empty
list still counts every product; a later release backfills those and refuses them in the
database. A list naming only unknown products was kept and counts nothing until the operator
saves a valid one.
Both lists are set on `PUT /backoffice/promo/ranks/config`, so changing one
writes the ladder's settings row with it; a save that leaves a list or `periodicMinimumWager` out
keeps the stored one, and only an explicit `null` clears the minimum.

A race names the products it counts, and an empty list is refused; a race created before that
rule counted every product, so it was given all four. A sportsbook stake counts toward a race
when the bet first settles other than as a void, and only its cash part, in the races open at that
moment. A reserve the provider never accepts and a freebet never count. A re-settle after a reopen
adds nothing, a void takes the stake back, and the next settle counts it again. A settle that
lands while a race's payout is closing it skips that race.

## Players below the first rank

The first rank may start at zero or above it. At zero, every player holds it from their first
counted bet. Above zero, a player who has wagered less holds **no rank**: they earn no rank
rakeback, no level-up bonus and no periodic bonus, and with a live streak they earn its unranked
rate instead (see [the daily streak](#the-daily-streak)). There is no placeholder rank for them;
the player's rank reads as none.

The rank moves before rakeback is computed, so the bet that crosses the first threshold already
earns that rank's rakeback, with any streak uplift. A sportsbook bet pays rakeback when it settles,
at the rank held then.

Moving the first threshold is safe on a live ladder. Raising it takes the rank from nobody who
holds it, and neither announces nor pays it to them again. Lowering it ranks a player who now
qualifies on their next counted bet, not at the moment of the save, and until then every read still
shows them unranked. A player who never made a counted bet is shown the first rank only when it
starts at zero.

## The counter is safe only where it is called

Advancing the counter has no idempotency guard of its own. It is called from inside the bet's own
transaction, below the wallet's duplicate-bet guard, which is what makes a replayed bet from a
provider harmless. Anything that moves that call above the guard, or calls it from somewhere
else, double-counts wagering and can pay a reward nobody earned.

## Reaching a rank, and being paid for it

Crossing a threshold does two things in the bet's transaction: it moves the player's rank, and it
records what that rank owed them at that moment. The money moves later, in a job.

The amount is taken when the rank is reached, not when the payout runs. An operator who prices a
reward after players have already passed that rank does not owe them anything retroactively -
they reached it when it paid nothing. This is also why a ladder installed with no amounts is
inert rather than dangerous.

One wager can cross several ranks at once, and each of them pays. A rank whose reward has no
amount pays nothing and is not recorded as owed.

Paying from a job rather than inside the bet is deliberate. A grant that fails - a rate missing,
a currency the wallet cannot place - is retried on the next run instead of being lost, and it can
never roll back the player's bet.

## Telling the player

A promotion is announced as `promo.rank.changed`, which the notifications module turns into an
in-app message naming the rank and what it now pays. The level-up bonus announces itself
separately, as any bonus grant does.

The bet's transaction cannot emit it: a player told about a rank the transaction then rolled
back was promoted by nothing. So the player's row keeps the rank last announced next to the rank
held, and a job on a one-minute tick announces every row where the two differ, then catches the
first up to the second. The announcement lags the bet by up to that minute. The catch-up is written before
the event goes out, so a message is never sent twice but can be lost: a process that dies, or a
publish that fails, between the two leaves the player caught up and untold. For a congratulation
that is the right way round - a retry that sends it again would be worse than one gone missing.

It is one message per jump, naming the rank landed on - a bet that crosses two thresholds is
congratulated once, though it pays both level-up bonuses. A first rank that starts at zero crosses
nothing and is never announced; one that starts above zero is announced like any other. A player under a responsible-gambling block is caught up without
being told, for the same reason they are not paid: a congratulation waiting at the end of a block
is a reason to come back.

## Periods, and what "played in the period" means

The daily, weekly and monthly rewards pay for a period that has closed. The operator anchors when
that happens: the hour a day closes on, the weekday a week closes on, the day of the month a
month closes on, all in UTC. The anchor decides **both** when the payout runs and which window it
covers, so a payout can never run on a Friday for a Monday-to-Monday week.

The jobs themselves are a plain tick - how often they run is deployment configuration, not a
business decision. Each run pays only a period that closed after the last one it settled, and
each payout carries the period's own key as the grant's idempotency reference. Between the two,
running the job more often, twice at once, or late changes nothing about who gets paid.

"Played in the period" is answered by what the player wagered **inside that window**, accumulated
per period as the bets happen - not by whether they have played since. A bet placed a minute after
a period closed belongs to the next one. The operator decides whether activity is required at all,
and how much of it: a minimum wagered inside the period, or any single bet.

Those counters are one row per player per period per kind, and a payout never reads one again
once its kind's watermark has passed the period. A daily job deletes them, measured against that
watermark rather than the clock: a counter goes only once it was last written more than a month
before the watermark - no period runs longer - and a kind that has never been paid keeps
everything, so a payout job that was down for weeks loses nothing it still has to settle. A
payout that fails transiently for one player - no rate for their currency, say - holds its kind's
watermark back, so every run walks that period again and the kind's counters stop being pruned. It
ends when the next period closes and the stuck one is left behind. A retry re-converts at the rate
of the moment, so a player already paid no longer matches their grant; that conflict, and a grant
the bonus engine refuses outright, count as settled and do not hold the watermark.

## What a periodic bonus is worth

`promo.rankPeriodic.basis` in platform config decides it, and defaults to `flat`.

- **`flat`** pays the tier's `dailyBonus`, `weeklyBonus` or `monthlyBonus` as is.
- **`margin`** pays the tier's `dailyBonusPercent`, `weeklyBonusPercent` or `monthlyBonusPercent`
  of the house edge the player gave up in the period: the own-money stake times `1 - rtp`, summed
  on the period counter as the bets happen, priced by the shared `houseEdge` rakeback uses. The flat amount
  becomes a cap, and a null amount leaves the bonus uncapped. A tier with no percent for a kind
  pays nothing of that kind. A bet whose rtp is missing, zero or malformed adds nothing.

Under `margin` a tier can also pay `dailyNetLossPercent`, `weeklyNetLossPercent` or
`monthlyNetLossPercent` of the player's net loss in the period, on top of the house-edge share:
`min(cap, margin × bonus percent / 100 + max(0, net loss) × net loss percent / 100)`, paying nothing
at zero or below. Net loss is the own-money stakes minus the own-money wins, kept on the period
counter in the ladder currency at the round's own conversion. A player who ends the period net up
gets only the house-edge share, and a tier with only a net loss percent is still paid. The flat
basis ignores the net loss percents, and they stay out of the 100 limit below, which bounds what a
bet's edge can fund.

The win reaches the rank through `recordWin` on `WAGER_TRACKING`, called by the bonus engine's
settle with the own-money part of the win, so a win paid on a bonus-funded stake adds nothing, and
neither does a win the wallet replays. A round's stake and wins count toward the net loss only once
the round closes, so a round still open at the period close is not a loss. A casino round closes on
a final win, a loss or the ledger's close, which the bonus engine passes on as `closeRound`; a
round the provider never closes adds nothing. A sportsbook bet closes when it settles other than
void, through `recordSettledWager`; a reopen takes the settled stake and win back out until the bet
settles again. A rollback takes back its share of the stake; a win already paid stays counted,
since the player keeps it. All of these follow the round's row, so a round with no row (bonus-only,
a missing rate, pruned) adds nothing. A closing round books into the period it opened in until that
period's payout has started (its terms are pinned), then into the open period. Pinning waits for a
close already booking into the period to commit, so the payout never reads a period mid-change.
The flat basis tracks no net loss at all. When activity is required, only a placed bet counts: a counter that a win or a
settlement opened alone does not qualify a player under either basis.

A tier's `rakebackPercent` and its three bonus percents may total at most 100, under either basis,
since one bet can fund all four. On the `margin` rakeback basis a streak uplift is trimmed so
`rakebackPercent × (1 + uplift / 100)` plus the `margin` bonus percents is at most 100, and they pay
at most the bet's whole edge. A tier already at 100 gets no uplift. On the `stake` basis rakeback is a share
of turnover and can exceed the edge.

Under `margin` a player with no counter for the period is never paid, whatever the activity
setting, and the minimum is still measured on the stake wagered, not on the margin. A rollback
removes a proportional share of the round's recorded margin under a row lock, bounded by its
remaining own-money stake. The round retains its converted contribution, so differing RTPs,
changed rates, and repeated callbacks cannot remove another round's margin. Partial reversals
use the round's blended margin. Open period counters are clamped at zero; lifetime wagered stays
monotonic. A rollback after its period closes still reduces the new period. The round's row is
written under either basis and for ineligible products too. The same daily job deletes it once it
was created more than 35 days ago, measured from the clock rather than a watermark, because a
rollback only reduces the period open when it lands. A rollback of a pruned round takes no margin
back.

## What a reward is paid in

A ladder can be priced in a unit the wallet cannot hold - a fiat ticker on a crypto-only operator
is the common case. Three settings resolve it, in order: the currency the player actually plays
in, the operator's fixed payout currency, and the ladder's own. The amount is converted at the
rate of the moment it is granted, and the wagering requirement follows the credited amount rather
than the priced one.

Paying in the player's own currency is not a courtesy. A bonus can only be wagered by bets in the
currency it was granted in, so a reward paid in a coin the player never bets with is a promise
they cannot spend.

## Claiming a periodic reward instead

Each periodic kind in the ladder's `rewards` takes a `payout`: `bonus`, the default, grants it
under the kind's wagering terms as above; `claim` pays it as real cash with no wagering, once the
player claims it. Level-up is always a bonus: a level-up sent with `payout: 'claim'` is refused,
with or without terms beside it. A claim-mode kind carries no terms: a wagering multiplier, expiry,
max bet or max win sent with it is dropped. The public ladder (`GET /promo/ranks/ladder`) and the
player's rank (`GET /promo/ranks`) carry `periodicPayout: { daily, weekly, monthly }`, each `bonus`
or `claim`, a kind with no terms configured reading as `bonus`, so a client can say which rewards
are claimed and paid without wagering.

Who is owed what does not change between the two: the activity rule, the minimum wager, the
`flat` or `margin` basis and the currency resolution all run first. Claim mode then leaves one
`promo_rank_periodic_reward` row per player, kind and period, converted into the paid currency at
that moment, so the amount owed does not move with the rate. The period's key is unique per player
and kind, so a rerun leaves nothing twice. No row is left for a player who could not claim it now:
an account that is missing, closed, suspended or self-excluded, or under a responsible-gambling
block, checked under the player row's lock in the transaction that would write the row. Such a
player is settled for the period, not retried, and the skip is logged at info level. Each row announces `promo.rank.reward.claimable`, which
notifications turn into a `rank.reward.claimable` message; `promo.bonus.granted` is not sent.

A period's terms, bonus or claim, are fixed by its first run in `promo_rank_period_payout`. A retry
finishes the period in the mode it started in, so switching a kind while a period is still
unsettled never pays it twice; the new mode applies from the next period, and the switch is logged
as a warning when a retry meets it. Saving a switch, or dropping the kind, also pins its last complete period, when
it is not yet settled, to the terms it was earned under, so a period that has not run yet, or one
that started paying before this table existed, still pays in its old mode. A period pinned as a bonus
while no bonus grant port is bound is skipped with a warning, as an unbound bonus always was. The claimable list is capped at the 100 oldest rows.

`GET /promo/ranks/rewards` lists the claimable rows, the 20 most recently paid, and what blocks a
claim. `POST /promo/ranks/rewards/{rewardId}/claim` pays one row in one transaction: a `cashback`
wallet credit keyed by the reward id, the row flipped to `claimed` with the claim's idempotency key
and the wallet transaction, an audit record, the balance event and `promo.rank.reward.claimed`. A
retry with the same key replays the first result; any other claim of a paid row is refused as
`already_claimed`, and a key that already paid another reward as `idempotency_key_reused`. The row
lock serializes two claims of one reward. Claims are refused, as rakeback's are, while a
responsible-gambling block is active (`restricted`) or the account is suspended or closed
(`account_blocked`).

A row never expires. A player who self-excludes or closes the account is paid every row left, as
`auto_paid`, by the same event and daily sweep that pay out rakeback; a cooling-off keeps them for
when it ends. `GET /backoffice/promo/ranks/rewards`, under `bonus:view`, lists rows by player,
status and kind with the wallet transaction each was paid by.

## Responsible gambling

A player under a responsible-gambling block is paid nothing, and the reward is not held for them
until the block lifts - a bonus waiting at the end of a self-exclusion is an incentive to come
back. If the block cannot be checked at all, nothing is paid to anyone: the module fails closed
rather than paying unchecked.

The bonus module's own grant path does not check this. It is checked here, before every payout.

## What breaks this module

- **A ladder with no settings row, or no ranks.** Both are fail-closed: wagering is not counted
  and nothing is paid. An operator that migrates without seeding gets an inert module, not a
  wrong one.
- **A bonus-mode reward priced with no terms.** An amount without a wagering multiplier and an
  expiry is not paid at all, because nobody decided what the player has to do with it.
- **The wagering engine returning before it reports the bet.** Then only players holding a bonus
  ever advance, and the ladder is quietly dead for everyone else.
- **A missing exchange rate.** Wagering in that currency is not counted, and a payout that needs
  the rate is retried rather than approximated.

## Rakeback

Every rank carries a rakeback percentage, paid on a qualifying bet's own-money stake: the part a
bonus grant funded never earns real money. Two platform-config switches under `promo.rakeback`
shape it, and both default to the original behaviour.

- **`basis`**. `stake` pays the percentage of the stake. `margin` pays it of the house edge, the
  stake times `1 - rtp`, where `rtp` is the fraction the game provider's adapter reports on the
  bet's `WagerContext`, priced by the shared `houseEdge`. A bet with a missing or zero rtp, or one
  above 1, pays nothing rather than a guess, and logs a warning.
- **`payout`**. `instant` credits it in the bet's own currency, in the bet's own transaction.
  `claim` writes each bet's rakeback to `promo_rakeback_accrual` and moves no money until the
  player claims it, with `claimMinimum` in the wallet reference currency.

A sportsbook bet, once the operator adds `sportsbook` to `rakebackEligibleProducts`, earns
rakeback when it settles other than void, not when its stake is reserved. A bet the provider
rejects or cancels earns nothing, and neither does a free bet's promotion-paid stake. The
sportsbook ledger reports the settle through `recordSettledWager`, so this works without the bonus
plugin, at the tier the player holds when the bet settles. A bet pays once. Its instant credit
is keyed to the bet and writes a `claimed` accrual with no claim, and no accrual or credit is
written while the bet already has an accrued, claimed or voided one, so a re-settle after a
reopen pays nothing even when the rate has changed. A reopen reverses an unclaimed accrual, so
the re-settle accrues afresh. A claimed accrual or an instant credit stays, as all paid rakeback
does; when the bet is then voided, each paid row is audited as `promo.rakeback.kept_on_void`
(system actor, with the player, bet and amount) so staff can adjust it by hand. A sportsbook bet carries no `rtp`, so it pays nothing under `margin`, nor at a streak's
unranked rate for a player with no rank. A `sportsbook` wager reported through `recordWager`,
rather than the sportsbook ledger's settle, earns no rakeback.

Upgrading: under `instant`, a sportsbook bet reserved before the upgrade was paid at reserve, and
that credit carries no key to the bet, so its settle after the upgrade pays it again. An operator
that counts `sportsbook` toward rakeback, or whose list is empty, settles or voids its open bets
before upgrading. During a rolling deploy a bet reserved on the old release and settled on the
new one is paid twice the same way, so keep `sportsbook` out of the rakeback products, or have no
sportsbook bets open, until every instance runs the new release. Under `claim` the reserve-time
accrual already blocks a second one.

A claim pays every unclaimed row in one transaction, one `cashback` credit per currency. The
`(userId, idempotencyKey)` claim row makes a retry replay the first result, and a second claim
racing the first finds its rows already taken and rolls back. A rollback of the round reduces or
reverses rows that are still unclaimed. A claimed or voided row keeps the stake and amount it was
priced on, because paid rakeback is corrected only by a manual adjustment, and absorbs its share
into `rolledBackStake` so a later rollback does not absorb the same share again. A claim and an
automatic payout are audited, and each credit's balance event is written in the claim's
transaction. Each credit also writes a `promo_rakeback_claim_payout` row, which is the player's
lifetime claimed total.

A claim is refused while a responsible-gambling block is active or the account is suspended or
closed. A player who self-excludes or closes the account is paid what is left automatically,
even below the minimum, with a daily sweep catching a missed event. The payout checks the account
again when it runs, so one reopened in between is not paid. Its exclusion read holds a shared
lock until payout commits, serializing a concurrent exclusion lift with settlement. A cooling-off keeps the
rakeback for when it ends. An hourly job reminds a player at most once a day, and only when a claim
would succeed. A player found below the minimum is checked again only once new rakeback accrues. An admin can void an unclaimed row with a reason. The void is audited. See
[ADR-0048](../adr/0048-claimable-rakeback-on-the-house-edge.md).

`bonus.rakeback_liability`, a read tool under `bonus:view` - the grant the rakeback admin routes
assert - gives per currency the unclaimed rakeback now, which is the operator's liability, and over
whole UTC days what accrued and what players claimed, by when they claimed it, each with the
accruals and players behind it, never converted across currencies. A partial index on the claimed
accruals' `settled_at` serves the claimed-in-range read. Its `rankRewards` reports the claim-mode
periodic rank rewards the same way, apart from rakeback: unclaimed now, created over the range, and
paid, claimed or auto-paid, by when they were paid. It is served only through the MCP kernel
(ADR-0042).

## The daily streak

A player who wagers the operator's minimum, in dollars, on a UTC day extends their streak by one.
The count has no ceiling and no automatic reset: it falls to zero only when a day is missed, or
when the operator switches the streak off. Only the real-money part of a stake counts, so wagering a
bonus never advances it, and a provider rollback takes a stake back out of the day it counted on,
undoing that day if it drops under the minimum. The operator sets the minimum, the products that
count, and the two things the streak pays.

**Rakeback rate.** From a configured day on, a qualifying player earns more rakeback. A ranked
player's rank rakeback is multiplied by one plus the milestone's uplift. A player with no rank
earns the milestone's unranked rate on the theoretical gross gaming revenue of the bet, its house
edge, and nothing without a usable return-to-player figure. The rate is the best the streak has
unlocked, the highest unranked rate and the highest uplift among the milestones at or below the
streak, so a later milestone with a lower rate never lowers it. It is read when the bet settles, and only while the player last
qualified today or yesterday, so a broken streak pays nothing before the daily close runs. The bet
that unlocks a milestone earns the previous milestone's rate, because rakeback is computed before
the streak advances. See [ADR-0051](../adr/0051-streak-milestone-rakeback-rate.md).

**Fixed rewards.** The first time a streak reaches a configured day it unlocks a one-time bonus. The
amount, rollover, claim window and optional max bet are captured at that moment, so editing the config later changes
nothing a player already holds. The player is told it is ready by a notification carrying the day and the captured amount with its currency, both optional for an event from before they were carried. The player claims it within the window, and it becomes a bonus in
the currency they play in, priced from dollars at claim time, with a rollover window as long as the
claim window. A reward that was claimed, expired or lost never unlocks again, except one taken back
because a same-day rollback undid the day that unlocked it. An hourly sweep settles unclaimed
rewards once their window closes, with an audit record each.

**Switching it off** ends every streak at the next daily close and stops new rates and rewards;
rewards already unlocked stay claimable until they expire. Switching it on starts everyone from
zero. A close that resets runs because the streak is off writes one audit record with the count. A self-exclusion or cooling-off forfeits unclaimed rewards without a notification, and
nothing is restored when it ends. Saving the config needs write access to bonuses and is audited
with the staff member who made the change.

## The rank challenge ladder

The rank challenge is a ladder of one-off prizes: the first player whose lifetime wager crosses a
tier claims it, and nobody else can. A claim is permanent, so an admin save may rename, re-price
or move a claimed tier but never remove it. Such a save is refused with a conflict error whose
data names the claimed tier keys and the reason (`RankChallengeLadderTierClaimedDataSchema`), and
the ladder stays as it was. Saves are also refused when the ladder changed since the admin loaded
it, and a change of currency is refused once any tier is claimed.

A save and a claim are serialized on one advisory lock, `LADDER_LOCK_KEY` in
`packages/core/src/promo/gamification/shared/rank-challenge-ladder.ts`. The save holds it
exclusively for its whole transaction. A wager takes it shared only when it crosses a tier nobody
has claimed yet, so a bet that crosses no unclaimed tier never touches it. Claimers do
not block each other on the lock, though two claims on the same tier still serialize on its unique
claim row, and a save waiting for the lock holds up new claims until it commits. Under the lock the
claim re-reads the tiers it is about to take and claims only those still on the ladder, in the
ladder's currency, at a threshold the player has reached, at the prize the tier carries then.
Whichever commits first decides: a claim that commits first makes the save refuse, and a save that
removes a tier first leaves the wager to claim nothing from it while the bet itself commits. Any
new path that writes a claim has to take the same lock, or a save can remove the tier under it.
