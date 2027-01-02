# Wallet

The money module: what it owns, and the invariants that are easy to break. The rules for any
balance change are in `docs/standards/money.md`; the crypto-rail rules are in
`docs/standards/custody.md`. `packages/core/src/wallet/AGENTS.md` routes between them.

`docs/catalog.json` is the exhaustive list of this module's tables, routes and events. This file
does not repeat it.

## What this module owns

- **The ledger.** A player's balance is a row here, and its transaction history is immutable. No
  chain and no vendor holds a per-player balance. A database trigger denies deleting a
  `wallet_transaction` row and rewriting what defines it (amount, type, currency, time, idempotency
  key, reference value); only the status, review, provider reference and `turnoverState` columns
  move, and `turnoverState` may go from unset to any state, then only from `deferred` to `counted`.
  `balanceAfter`, `realShare`, `reversedTransactionId` and `turnoverContribution` are filled once and
  then frozen. `balanceAfter` is the player's balance in that currency after the row moved money,
  set in the same transaction as the move. Older rows and unsettled deposits can have an empty
  balance stamp. A withdrawal request is stamped when it debits the balance. A failed or rejected
  withdrawal or a failed swap records a separate credit linked to the original debit, with its own
  balance stamp. A withdrawal settled by an operator links the existing manual credit when its
  reconciliation finding is resolved. Historical refunds remain reflected in the original debit's
  terminal status. For a stake partly funded by a bonus, the ledger records the full stake, win or
  bet reversal. Only the real share moves the balance. A row in a final status (`completed`,
  `failed`, `rejected`, `cancelled`, `refunded`) cannot be reopened by the trigger. The trigger
  allows TRUNCATE for cleanup. A migration that has to repair rows disables the trigger itself.
- **The product on a history row.** A row whose provider name starts with a product and a colon,
  as `sportsbook:<provider>` does, reports that product; any other row reports `product: null`.
  The `products` filter matches those prefixes in SQL before paging, so `total` agrees with it. The
  wallet knows only the product names, never what a product's rows mean.
- **The asset catalog.** The currency-and-network pairs the operator accepts, and for each pair the
  vendor's own asset identifier, the minimums, the fee, and independent switches for deposit and
  withdrawal. Which pairs exist is operator configuration, not code.
- **What a pair knows about its chain.** Decimals, a network label, an address format, the native
  currency with its provider asset id, and the contract address, taken from the custody provider
  when the pair is created or its provider asset changes. The label is the exception: an operator may
  set it, and a changed provider asset fills it only when it is empty. Withdrawal precision reads the
  stored decimals first. A payout address must match the stored format, and the built-in rule too
  when core knows the network by name, so a new chain needs no core change.
  All null means nobody described the pair, and the built-in rules and the adapter's
  `withdrawalDecimals` decide alone. Core does not backfill old pairs: an operator fills them with
  a one-off script. Saving the same provider asset id again does not ask the provider.
  The provider asset cannot change while a withdrawal of the pair is in flight, and a withdrawal
  re-reads the pair under a lock before the debit, so it is never debited in a precision the new
  asset cannot pay. For the same reason a pair the provider describes cannot be created while a
  withdrawal on its network is in flight, and creation waits for debits in that currency.
- **The custody surface.** Issued deposit addresses, saved payout destinations, per-player vendor
  containers, the sweep, reconciliation findings, and the withdrawal approval path.
- **Its agent surface.** A read tool over a player's balances, recent money movement and
  withdrawals still awaiting a decision, and an action type that holds a player's waiting
  withdrawal for manual review. Three operator-level read tools: the withdrawal queue (its counts,
  totals, average wait and oldest waiting withdrawals, with no review note, address or hash),
  a tagged segment's completed deposits compared between two windows, priced into the fx
  pivot, and `transactions.find`, the ledger rows of at most 92 days by type, status, player,
  currency and amount, each by `transactionId` and `playerId` (a withdrawal's `transactionId` is
  its `withdrawalId`). All are served only through the MCP kernel (ADR-0042).
- **Read-only money facts for other modules.** Lifetime deposits and withdrawals, the last
  deposit, wagered turnover and recent withdrawal requests, read through the wallet's read port rather
  than its tables. Every total is priced into the fx pivot at today's rates and reads as
  unknown, never as a partial sum, when one of its currencies has no rate. A deposit counts from
  when it reached the balance, so a held one counts from its release, and a withdrawal request
  counts exactly when the auto-approval velocity check would count it.

## Ledger API v1

`LEDGER_API_V1` (contracts) is the surface a casino provider bridge and the sportsbook move money
through, so neither imports wallet or round tables. Arguments and answers are the plain schemas in
`contracts/schemas/ledger.ts`; a later HTTP transport carries the same ones. It orders the
`WALLET_COMMANDS` and `GAMING_COMMANDS` calls and holds no money logic of its own; `sportsbook.*`
is `SPORTSBOOK_LEDGER` unchanged.

- **One transaction per keyed op.** `bet`, `win` and `reverse` each lock their key, move the money,
  add it to the round, write the outbox events and store their answer in `ledger_api_request`, all
  in one transaction. A refusal undoes its moves but is stored as the key's answer, so a retry
  gets the same refusal even after a deposit. A refusal about the request itself, or one the ledger
  could not decide because a projection heartbeat is stale (ADR-0066), stores nothing, so a retry of
  the same key is decided again (`STORES_REFUSAL` in `ledger-api.service.ts`). A blocked player is
  refused as blocked and stored even while the heartbeat is stale.
- **The key is (`providerName`, `providerRefId`) plus a fingerprint.** The fingerprint is a hash of
  the whole request with amounts canonicalised, so `10` and `10.00` are one request. The same key
  and fingerprint answers `replayed` with the stored answer, balance included, even after the
  balance moved on. The same key with any other field changed is refused `fingerprint_mismatch`.
  `providerName` may not be `internal` and may not hold a `:`.
- **A rollback that arrives before its bet** is refused `bet_not_found` and leaves a tombstone: its
  stored refusal names the bet as its target, so that bet, when it lands, is refused
  `already_reversed` and moves nothing, with or without `reverseRef`. A reverse naming a key some
  wallet already holds (another player's bet) leaves no tombstone, so it cannot block the real one.
  `reverseRef` still takes and returns a stake for a rollback the ledger never refused.
- **A reverse returns the whole stake once.** A second key naming the same bet is refused
  `already_reversed`. The wallet enforces it too, so a bet a bridge reversed straight through
  `WALLET_COMMANDS` is not reversed again here, and the reverse here is not repeated there:
  - A `bet_reversal` credit that names its bet (`reversesTransactionId`, stored set-once in
    `wallet_transaction.reversed_transaction_id` under a unique index) is refused
    `WALLET_BET_ALREADY_REVERSED` when another reversal named that bet. It is refused
    `WALLET_REVERSAL_UNMATCHED` when the row is not a completed bet of this wallet, is on another
    provider, round or currency, or is smaller than the reversal. A `reversesTransactionId` that is
    not a uuid names no row and is refused the same.
  - A `bet_reversal` that names no bet is refused `WALLET_REVERSAL_UNMATCHED` when it carries no
    round id or its round has no stake in its currency. With bonus wagering on, a named one with no
    round id is refused the same, so a bonus-funded stake is never returned as cash.
  - Every `bet_reversal` on a round, named or not, is refused `WALLET_BET_ALREADY_REVERSED` when
    the round's reversals would exceed its stakes.
  - A reversal always runs in a transaction, opened for a caller that passes a bare db, so all of
    this is read under the wallet row lock and concurrent reversals of one round see each other.
  - In-core reversals name their bet: this API's `reverse` and `bet` with `reverseRef`, and a
    sportsbook cancel or void, which names the reserve's stake or the stake its last reopen
    re-collected. The one exception is a void that also returns what offsets and collects took of
    that reopen's debt: it credits more than the stake row, so it names none and the round cap
    bounds it. A rollback that carries another round id than its bet goes through `reverse` here,
    which finds the bet by `targetRefId`.
  - With bonus wagering on, a reversal returns the funds that paid for its bet. One that names no
    bet takes the oldest same-amount bet still outstanding, else a pro rata share of the round. A
    win is split over every outstanding stake, own cash included (ADR-0073).
  - `WALLET_REVERSAL_UNMATCHED` is final, and this API answers it `bet_not_found`. A bridge that
    credits reversals straight through `WALLET_COMMANDS` maps it to a code its provider does not
    retry; an unmapped one usually answers a server error, which the provider retries forever.
  - A partial unnamed reversal followed by a `reverse` of its bet here returns only the partial
    amount: the round cap counts it, so the `reverse` of the whole stake is refused
    `already_reversed`.
- **A reverse takes the stake off the bet's own round.** A bet placed here keyed its round and its
  ledger row with one `externalRoundId`, so its reverse always lands on that round. A bet a bridge
  wrote before it keyed rounds as it does now may hold the provider's raw round id while its round
  is keyed another way (per player, since one live table round id is shared by its players): the
  bridge passes that round's key as the reverse's `externalRoundId`. It must name this player's
  existing round of the reverse's `gameId` and the bet's currency that still holds the stake, or
  the reverse is refused `round_mismatch` with nothing moved; a named round is never opened. A
  bet placed here ignores a named round and logs a warning. Without one, a bet not placed here
  falls back to its raw id and opens a second round, or is refused `round_mismatch` when another
  player's round holds that id. The reversal's ledger row always carries the bet's own round id.
  A bet row records no game, so `gameId` is pinned only through the round: a bet placed here, or
  one with a named round, is refused `round_mismatch` on another game; the raw-id fallback is not.
- **A stored answer carries the balance from the first apply.** A bridge that needs live funds
  calls `balance()`.
- **The `reversed_transaction_id` unique index is built without `CONCURRENTLY`**, as the
  `wallet_transaction` indexes of migrations 0029 and 0035 were: the column is new and empty, but
  the build still holds a write lock on `wallet_transaction` for one scan of the table.
- **`ledger_api_request` is the reverse-once guard for this API's own keys.** A TRUNCATE of it
  removes that guard (the wallet's own guard above stays). The table grows with every key and has
  no retention yet.
- **`closeRound` on an `externalRoundId` the ledger has not seen** opens that round empty and
  closes it, as a provider's end-of-round for a round of zero legs would. A later bet, win or
  reverse on that round still lands and updates its totals, though the round stays closed. A round
  of another player, game or currency is refused `round_mismatch`.
- **A round is one currency.** A bet or win in another currency on it is refused
  `round_mismatch`, so a win can open a new currency balance only on a round with no stake, a
  free-round result.
- **A key the wallet already holds from a direct `WALLET_COMMANDS` call** answers `replayed` with
  what the wallet reports and stores nothing.
- **Refusals are typed.** A malformed amount, zero or negative stake is `invalid_amount`; RG,
  bonus max bet, balance, unknown game or product and round ownership each have their own reason.
  Any other malformed field throws: it is the caller's bug. UUIDs are compared in lower case.
- **Only `wager` is strict.** A misspelt wager key fails rather than vanishing; the other argument
  objects ignore unknown keys, so a newer bridge can send a field an older ledger does not read.
- **A stake reads `ledger_play_eligibility`, never the identity tables.** Identity writes every
  change, restriction or lift, through `PLAY_ELIGIBILITY_PROJECTION` in the transaction that makes
  it, so the two commit or roll back together, and emits `identity.play_eligibility.changed` in the
  same transaction for a process without the wallet. Identity's version is the truth: a row held
  ahead of it is overwritten and logged as an error. A replayed event or a backfill writes only a
  missing, older, or same-version-but-different row. A user without a row is refused, and a time
  bounded block is judged at read time. A script that writes the RG, `isActive`, ban or player
  status columns directly must run `backfillPlayEligibility` (`@openora/core/pam/identity/seed`)
  after it; identity also runs it at every boot, where it serves routes. A deposit reads the same
  projection and the same freshness check as a stake, so it never row-locks the player; a stale
  projection refuses it with a 503. Sportsbook sessions (open, provider lookup, the ineligible
  sweep) read only the projection. The on-ramp, bonus offers and grants, the gamification streak,
  race and rank-challenge payouts, tag and notifications read the projection too, and only fall
  back to `PLAY_ELIGIBILITY` where the wallet module is not loaded. A script that writes the
  eligibility columns directly must still run the backfill, or these paths keep reading the old
  row. See ADR-0056.
- **Deposit, wager and loss limits are read from `ledger_user_limit`, never `user_limit`.** Compliance
  writes them through `RG_LIMIT_LEDGER` in the transaction that changes a limit. The event replay
  writes only a strictly newer version; the backfill repairs drift by re-publishing under a new
  one. A limit with no rate into its currency, or no currency, refuses. A script that writes `user_limit` directly must run `backfillRgLimits`
  (`@openora/core/compliance/seed`) after it; compliance also runs it at boot and re-projects
  recently changed limits on every `rg-monitor` tick. See ADR-0057. A `bet` debit checks the
  wager and loss limits together; a loss refusal is `wager_limit_exceeded` with
  `data.limitType: 'loss'`, and the wager limit is reported when both refuse (ADR-0069).
- **Session time limits are read from `ledger_session_limit`.** Compliance projects the limit with
  the player's latest active sign-in and its latest expiry; a `bet` debit is refused once the
  minutes since that sign-in reach it, once the expiry has passed, or while the player has no
  active sign-in (`startedAt` null), as `wager_limit_exceeded` with `data.limitType: 'session'`,
  checked before wager and loss rows. The time is `clock_timestamp()`, read after the slot locks,
  and the wager and loss windows use the same reading. Identity re-publishes through
  `SESSION_LIMIT_CLOCK` in the transaction that ends a sign-in, so a sign-out refuses the next
  provider `bet` at once. A snapshot without `session` leaves the row as it is (ADR-0070).
- **Other modules read wallet money through `WALLET_READER`, never the tables.** Only analytics
  and test seeding import `@openora/core/wallet/schema`. A new read is a reader method that takes
  the caller's `tx`, with a parity case in `wallet-reader-parity.int.test.ts`. See ADR-0058.

## Rules that are easy to get wrong here

- **A fee is charged beside a wager, never as one.** A fee debit and its refund credit go through
  `WALLET_COMMANDS` in the caller's transaction and need `providerRef.providerRefId`, so a retry
  replays instead of moving twice, even after the player is barred. A fee is paid from real money
  only, is refused like a bet for a player barred from play, and passes the bonus lock and the
  turnover gate, since it is house revenue and not an outflow. It is not a stake: it adds nothing to
  bonus wagering, deposit turnover, the RG wager and loss spend, GGR or the activity totals. The
  financial summary reports it on its own fees line.
- **A fee refund names its fee and returns it once.** It carries the fee's id in
  `reversesTransactionId`, stored set-once like a bet reversal's, and is refused
  `WALLET_FEE_REFUND_UNMATCHED` when that row is not a completed fee of this wallet on the same
  provider, round and currency, or is smaller than the refund. A refund of a fee another ref already
  refunded is refused `WALLET_FEE_ALREADY_REFUNDED`; a retry of the same ref replays. A reused ref
  that names another fee throws `WalletReplayMismatchError`. Every refund writes a
  `wallet.fee.refunded` audit row in the credit's transaction. A fee sent as a credit, or a refund
  as a debit, throws `WalletCorrectionTypeError`.

- **A bet a bonus's class rules keep off its buckets reports what that class may spend.** When the
  bet's class cannot be covered from the buckets it may draw on, the debit is refused and reports
  the funds the class may use, real money included, not the whole real and bonus balance. Nothing
  moves and no audit row is written (ADR-0063).

- **A bet reversal or a fee refund always leaves an audit row, written in the credit's
  transaction.** A bet, win or fee at or above `wallet.significantAmountThresholds[currency]` does
  too (a decimal string per currency; a currency without an entry, or no map, records nothing). The
  threshold is compared per single bet, win or fee in its own currency; aggregates over a window are
  not tracked.

- **A currency does not identify a chain.** Anything that reconciles, prices, or limits works on
  the currency and the network together. Only a fiat rail and an internal movement have no network.
- **Every ledger row records its direction explicitly.** Direction is never inferred from the kind
  of transaction: a cash transfer between players writes the same kind for the sender's debit and
  the recipient's credit.
- **A donation, a gift and a rain credit their recipient a bonus grant, never cash, by default.** The
  sender's leg is an ordinary cash debit of the transfer's own kind. In the default `bonus_grant`
  mode the recipient's leg is a wagered bonus grant: it writes no ledger row and moves no settled balance, and when the recipient's bonus slot is
  taken it is created pending until they activate it. A credit of any other kind is paid as that
  kind says, and an integration that wants a wagered transfer sends a donation. The grant is
  deduplicated on the recipient, the transfer's kind and the caller's reference, without the
  provider name, so that reference must be unique per transfer across provider names. A credit the
  wallet refuses for a missing wallet or a currency mismatch is reported as a refused outcome, not
  thrown, so a caller that has already debited the sender in the same transaction must fail on it to
  roll the debit back. With `wallet.transferCredits` set to `cash`, the recipient's leg is a ledger
  credit of real money instead, which needs a provider reference and carries a turnover requirement
  when its kind is in `wallet.turnover.creditTypes` (see the turnover section below).
- **A deposit, withdrawal or manual adjustment records its reference value once, when written.**
  The reference currency is the player's deposit-limit currency, else their wager-limit currency,
  else `wallet.defaultReferenceCurrency`; a loss limit's currency is never used. The rate and its timestamp are stored with it and never
  recalculated. With no fresh rate the row is not written: a request fails with a typed error, and a
  deposit webhook fails so the vendor redelivers it.
- **An address-based deposit under its asset's minimum is not credited.** The floor is the row for
  the event's network. With none named it is the row of the one network the address was issued
  on for that currency, and if the address has no such row or several, the lowest row. A row with
  deposits switched off still counts, and a named network with no row takes the currency's lowest
  row. A zero amount is refused whatever the floor, with `minDeposit: null` when the currency has
  no row. The refusal, a `detected` status and a `failed` status each leave one audit row under
  the player, guarded by `wallet_deposit_status_event` in the same transaction, so a redelivery or
  a poll adds nothing. The first refusal stands if the minimum later drops. A credited or refunded
  deposit audits no later status, and a failed one no later detection. A refused deposit gets its own
  `below_minimum_deposit` finding: filed in the refusal's transaction, it carries the address, tag,
  tx hash and sender, can be credited or refunded by an admin, and is left out of the open count
  behind `alertThreshold`. If an unreadable poll report of the same id came first, its
  `missing_deposit` finding stays beside the refusal with no amount, and can only be dismissed. The finding and the audit row
  name a network only when the event reported one or the address has a single row of that
  currency. With no network named, an address holding several currencies resolves to its row of
  the event's currency. A status event in another currency than every row of its address, with no
  network named, is logged and records nothing. An event with a malformed amount or an empty id
  answers an error on the webhook, so the vendor retries it. An amount with more decimals than the
  ledger keeps is malformed too, and is never rounded. The poll files a polled deposit with a
  malformed amount as a `missing_deposit` finding with no amount and the raw string, escaped and
  cut to 200 characters, in its detail. An admin can only dismiss it until a readable report of the
  same id completes the open row, once and with an audit record of both amounts; a dismissed or
  resolved finding stays as it was. An id already on the ledger or refused below minimum files
  nothing, and a blank id or a malformed status event is logged and skipped. A
  finding for a zero amount can be dismissed but never credited.
- **A bet row records what the bet was placed on.** `wager_product` comes from its `WagerContext`,
  and so does `wager_rtp` when it is a fraction in [0, 1]. A malformed rtp is stored as NULL rather
  than refusing the bet. `houseEdge` in `@openora/core/server` prices it.
- **A withdrawal's network fee comes out of the amount the player entered.** The player is debited
  the full amount, the row records the fee, and the provider pays out the amount minus the fee. An
  amount that does not exceed the fee is refused. A refund returns the full debited amount.
- **Whether a withdrawal needs KYC is compliance's decision, asked through `KYC_WITHDRAWAL_POLICY`.**
  `kyc.gateWithdrawals` switches the request-time check on; auto-approval always asks. An admin
  approval asks again, so KYC revoked while the withdrawal waited refuses it.
- **A player carrying the `withdrawal_lock` tag cannot take money out.** The request is refused
  before any debit, and neither an admin nor auto-approval can approve a withdrawal that was
  already waiting when the lock landed; it stays queued and can still be rejected. The tag is
  read through `PLAYER_TAGS`.
- **A player can ask whether withdrawals are open before submitting.** `getWithdrawalAvailability`
  answers only the signed-in player, with `open`, `locked` or `verification_required`; it names no
  tag, reason or actor. `verification_required` follows the request-time KYC rule for a zero
  amount: `kyc.gateWithdrawals` is on, completed deposits are over the threshold and KYC is not
  passed. A client treats the answer as a notice: a large amount can still need KYC after `open`,
  and the request-time check decides.
- **The withdrawal controls are required ports (ADR-0059).** The wallet refuses to boot without
  `WITHDRAWAL_SECURITY`, `KYC_WITHDRAWAL_POLICY` and `PLAYER_TAGS`. The lock, the PIN lockout
  and KYC are read at request, at approval (admin or auto) and once more after the approval
  flip, before the payout. One that lands after the flip sends the withdrawal back to the queue
  with reason `withdrawal_lock`, `withdrawal_pin_locked` or `kyc_required`, or
  `control_check_failed` when a port throws.
- **Only the tag module's screening verdict can auto-approve a withdrawal (ADR-0059).** A
  request always answers `pending`. The tag module consumes `wallet.withdrawal.requested`,
  commits `withdrawal_review` when it is due, and emits `tag.withdrawal.screened`; with a
  withdrawal screener bound, a `tag.withdrawal-screening` job emits it after the screener answers,
  and that queue must be consumed somewhere (`JOB_WORKERS`). The verdict carries `reviewRequired` for this
  withdrawal's own amount. A
  withdrawal whose verdict never arrives stays in the manual queue, and so does one whose verdict
  asks for a review while `withdrawal_review` is in the effective `excludeRiskFlags` (the default).
  A verdict without `screenerReviewRequired` waits for a person whatever `excludeRiskFlags` says.
  A redelivered verdict changes nothing.
- **A consumer's withdrawal screener can hold a withdrawal (ADR-0068).** The requested event
  carries the rail, network and destination, which the tag module hands to the optional
  `WITHDRAWAL_SCREENER` before it emits the verdict. A hold moves the withdrawal to `on_hold` with a
  system `wallet.withdrawal.held` audit row before any config gate, so no later verdict pays it. A
  screener that throws emits no verdict, so the withdrawal waits for a human. See
  `docs/adapters/withdrawal-screener.md`.
- **A withdrawal stuck in one state is reported, never refunded (ADR-0059).** Reconciliation
  files `stuck_withdrawal_requested` for one still `pending` or `on_hold` after 24 hours,
  `stuck_withdrawal_approved` for one approved past `reconciliation.stuckAfterMinutes` with no
  provider recorded, and `stuck_withdrawal_processing` for one handed to a vendor past that
  cutoff whose status check failed. Each is filed once per withdrawal, can only be dismissed,
  and closes by itself, with its audit row, once the withdrawal leaves that state. A withdrawal
  that comes back to that state reopens the finding the cycle closed, audited as
  `wallet.reconciliation_finding.reopened` with the closed row as its `before`; one a person
  closed stays closed. An approved
  withdrawal with no provider also goes back to the queue as `pending` with reason
  `never_dispatched`, so a person approves it again; a dispatch still running for it never
  reaches the vendor.
- **The staff list of reconciliation findings names the player each one is about.** Each item of
  `reconciliation.list` carries `playerId`: the player who owns the wallet of the finding's
  transaction; otherwise the single owner of the issued deposit address matching the finding's
  address, tag and network, by the same rule deposit crediting uses
  (`WalletService.depositAddressOwners`); otherwise `null`. A `ledger_request_mismatch` names the
  owner of the transaction the ledger answered with, which can differ from the player the request
  was for, and names no one when the ledger does not hold that transaction. The list needs the
  bound `IDENTITY_READER` to implement its optional `getPlayerIdsByUserIds`: without it, a page
  holding a finding with an owner to name answers an internal error, and the wallet warns at boot.
- **Reconciliation holds the ledger against what other services said it should hold.** Each cycle
  runs these checks one by one, so one that fails is logged and named in `failedChecks`, and the
  rest, the vendor diff and the completed run still go ahead; the run's own alert names it, so a
  check that fails every cycle alerts every cycle. None moves money.
  `ledger_request_mismatch` is a Ledger API request in the window whose answered transaction is
  missing or differs in type, currency, key, amount or player (the last two only on requests that
  recorded them); `ledger_unrequested_transaction` is a bet, win or reversal keyed by a provider
  with no request under its key, counted only from that provider's first request on. Each is filed
  once per key, nothing closes it, and its dismissal takes a super admin.
  `play_eligibility_drift` and `rg_limits_drift` are a player whose projection is behind what
  identity and compliance hold now, differs from it at the same version, or is still ahead of it
  with another state once the owner is read again (`PLAY_ELIGIBILITY_SOURCE`, `RG_LIMITS_SOURCE`,
  optional). A player behind is caught up from the owner's snapshot, as the owner's event would
  have; one off the owner at its own version, or still ahead, is re-published through the owner's
  own writer, at most `batchSize` successes in at most twice that many attempts a cycle
  (`projectionRepairsDeferred` counts the rest, and the run alerts when it is above 0). When the
  owner runs without its routes in the same process, which is how a money process loads it, the
  repair writes none of the owner's tables: it emits `identity.play_eligibility.repair_requested` or
  `compliance.rg_limits.repair_requested` in a transaction of its own and returns no failure, and
  the owner in a process that serves routes re-publishes each player on delivery, so a request made
  twice is harmless. Nothing is counted as repaired until a later cycle finds the player in step.
  The finding closes the next cycle that finds the player in step; a drift that comes back after one
  was dismissed or closed is filed again. `outbox_relay_lag` is the oldest unrelayed event older
  than `reconciliation.outboxLagAlertMinutes` (default 5), and `event_dead_letters` the broker's
  dead-letter streams holding more than `reconciliation.deadLetterAlertThreshold` entries
  (default 0): one finding per incident, not one per event, closed once the backlog clears. A lag
  finding dismissed while the outbox is still stuck is filed again the next cycle. These
  four close themselves when the condition clears, audited as the system; a person can still
  dismiss one. Each check that files anything raises one `wallet.reconciliation.alert` per cycle
  through the outbox, in the transaction that files its first finding. A pipeline incident alerts
  twice on purpose: through the outbox, and straight on the broker, best effort, in case the outbox
  is what stalled.
- **The ledger invariant baselines only rows nothing can still change.** Each run checks every
  wallet balance against its latest baseline plus the ledger rows after it, and moves a clean
  pair's baseline to a cut: the grace back, an hour unless `ReconciliationService` is built with
  another `ledgerBaselineGraceSeconds` (a finite number of seconds, zero or more, refused at
  construction otherwise), before the pair's oldest row still in a non-terminal status, and before
  the start of the oldest transaction open on the database, read in a statement of its own just
  before the check. A transaction open longer than the grace holds the cut back, and the run logs
  a warning with that session's pid, application name and age. `pg_stat_activity` shows the
  reconciliation only the sessions of its own database role unless that role has
  `pg_read_all_stats`, so grant it, or run every wallet writer under the same role: a writer it
  cannot see can commit a row behind the cut, and the next run files a breach for money that is
  there. Set `idle_in_transaction_session_timeout` on the database, so a session left idle in a
  transaction cannot hold the cut back for good.
- **The baseline backfill skips a pair it cannot price.** One ledger row after the cut without the
  figures to price it, usually because its resulting balance was never stamped, leaves its wallet and
  currency without a first baseline, so the invariant cannot check that pair. The usual case is an
  old withdrawal still pending or on hold, because it also holds the cut back behind itself. Settle
  it, then run the backfill again.
- **A baseline that disagrees with the last stamped balance is filed, not inserted.** The backfill
  opens a finding for that wallet and currency and leaves the pair out while the finding is open, so
  running it again changes nothing. Once the difference is explained, resolve the finding as
  rebaselined.
- **A manual credit that settles a held row needs both lists.** A finding kind added to
  `HELD_ROW_SETTLED_BY_CREDIT` (`reconciliation.service.ts`) also needs its `settledByHand` case in
  `ledger-invariant.service.ts`. Without it the invariant counts the credit but not the debit it
  repays, and files a breach on a correct balance.
- **A module's withdrawal hold blocks every withdrawal the same way, under its own reason.** A
  module places and releases its hold through `WALLET_COMMANDS` in its own transaction, keyed by
  (player, source), and releases only its own. The wallet audits each change in that transaction.
  A player with no wallet row cannot be held. It is not the `withdrawal_lock` tag: that one is an
  investigation an admin owns, and a hold lives exactly as long as the state the module keeps
  (ADR-0046). A hold or lock that lands after an approval sends the withdrawal back to the queue
  before the provider call, and that step writes its own audit row and
  `wallet.withdrawal.requeued` event.
- **Real money a live bonus ties up stays in its currency.** With the bonus module bound, the
  wallet asks the sealed `BONUS_FUND_LOCKS` port after every debit but a bet, a loss, a fee, an
  admin debit or a correction, on that debit's transaction. A grant's real-cash buckets lock when
  its terms say so, and a deposit grant's do by default. Locked money is
  `min(real balance, Σ A + B)` over the player's active, unexpired locking grants in that
  currency. An outflow that would dip into it is refused with `BonusFundsLockedError` (CONFLICT,
  the operator's `promo.bonus.lockedFundsMessage`) and rolls back. A withdrawal does this only
  when `promo.bonus.withdrawalWhileActive` is `block`; under the default `forfeit` it forfeits
  every live grant instead, through `BONUS_LIFECYCLE.forfeitHeld` when no module binds the lock.
  A withdrawal request may carry `acknowledgedBonusGrantIds`, the grants the player was warned
  about: a live grant missing from it refuses the whole withdrawal with
  `BonusForfeitNotAcknowledgedError` (CONFLICT, `data.reason` `bonus_forfeit_not_acknowledged`,
  `data.grantIds` the grants nobody acknowledged) before any grant closes, so a grant created
  after the warning is never forfeited unseen. Without the field every live grant is forfeited.
  The optional `WALLET_COMMANDS.movableFunds` reports the same figure under the same locks, for a
  transfer's own transaction (ADR-0064), and the whole balance as locked while a turnover
  requirement is unmet. For display, `GET /wallet/balance`, `GET /wallet/balances` and the
  `wallet.activity` agent tool add optional `locked` and `free` to each balance when a bonus module
  is bound or a turnover requirement is on, from the same computation in one snapshot without row
  locks. Staff read the same figures for one player on `GET /backoffice/promo/players/{userId}/funds`
  (`transaction:view` and `bonus:view`), where `locked` and `free` are always present. A swap is
  refused only by the bonus lock, so what a swap may still move is `bonusLocked`, the bonus lock
  alone, which appears on each balance while a turnover requirement is on. A withdrawal is held back
  by the bonus lock only in `block` mode; in `forfeit` mode a withdrawal of any size forfeits every
  live grant. An operator clawback goes through an admin or correction debit,
  which the lock never checks. A process that loads the wallet without the bonus module, a split
  manifest included, fails its boot in `block` mode and locks nothing in `forfeit` mode.
- **A correction debit is never refused for a short balance.** It collects what the balance holds
  and reports the rest as a shortfall the calling module records as debt. Its ledger row carries
  what was collected and what was asked, a zero collection included, so a retry with the same
  reference replays the first result and one asking a different amount is refused. Each row it
  writes is audited as `wallet.correction.debited` in the caller's transaction. It never takes
  back more than its round paid into the real balance: a payout reversal is capped by the real share
  of the round's wins less its earlier reversals, and a re-collected stake by the real share of the
  round's stake reversals less its earlier corrections. Correction and hold audit rows are filed
  under the player.
- **A different request on a used reference is refused.** A `debit` or `credit` whose provider
  reference is already on a ledger row replays it only when it asks for what that row moved: the
  same wallet, type, direction, amount at any scale, currency (when the request names one) and
  round (when the row has one). An older row with no direction matches either one. A correction
  debit's row never matches, so a `debit` or `credit` on a correction's reference now throws
  instead of answering `moved: false` as it used to. Anything else throws
  `WalletReplayMismatchError` and moves nothing, even for a caller that catches it and commits. The
  product is not compared, since it moves no money and a recategorized game must not refuse a true
  retry. A debit replay that names no currency answers in the currency the first call moved. An
  amount must be a positive decimal with at most 18 places; `1e1` or a 19th decimal is refused
  with `WalletCommandAmountError` (exported from contracts) before anything is written. A caller
  holding a vendor number expands exponent form first with `expandMoneyExponent`, as casino
  `endRound` does: `1e-7` pays `0.0000001`, while a win that still cannot be stored throws
  `WinAmountInvalidError`, leaves the round active and is logged at error level with the round id
  and the raw value, which reaches the bound error tracker.
- **Every bet, win and reversal leg of a round carries its `externalRoundId`.** RG spend nets a
  round's legs by it, and a leg without one never offsets a stake. A correction debit without one
  is refused, since a reversal outside its round would drop out of loss spend, and a plain `debit`
  or `credit` never writes a `win_reversal`. A round's payouts and reversals count only when all
  its bets fall inside the limit window, and a round's stake never nets below zero.
- **A withdrawal asks for the Withdrawal PIN, and pays only a saved address that has waited.** The
  PIN is checked through `WITHDRAWAL_SECURITY` before any other check, so every guess is counted; five
  wrong ones in a row lock withdrawals for 30 minutes, and a right PIN does not lift the lock. The
  destination must be in the player's address book and saved at least
  `wallet.withdrawalAddressWaitHours` ago (24 by default; 0 makes a saved address usable at once), so
  an address named only at withdrawal time cannot walk around the wait. Auto-approval holds a payout
  to an address still inside the wait for a human as well. Saving an address asks for the password
  (and the 2FA code when enrolled) and mails the player.
- **Cross-module money moves through the wallet's command port, inside the caller's transaction.**
  Another module never reads or writes wallet tables directly, and a transfer is never settled over
  an event.
- **A vendor call is not transactional.** Persist a recoverable state first, make every settlement
  transition idempotent, and compensate a failed held withdrawal exactly once.
- **The balance stream carries a signal, not an amount.** A dropped frame must not be able to leave
  a stale number on screen, so the client refetches. Every event that moves a settled balance
  publishes one, both legs of a cash transfer between players included. A transfer credited as a
  bonus grant publishes one for its sender's debit only.
- **A held withdrawal waits for an admin.** Holding moves no money: the funds were taken when the
  withdrawal was requested. An admin approves or rejects a held withdrawal the same way as one
  still waiting, and auto-approval only ever takes a withdrawal nobody has held. Only a waiting
  withdrawal can be held, and holding one already held changes nothing, so a replayed proposal
  holds it once.
- **Buying crypto with fiat never credits the ledger.** An on-ramp vendor delivers to an address
  this module issued, and the ordinary deposit path credits the coins when they land. The vendor's
  status updates move only the order record, owned by `wallet_on_ramp_order`, and the audit log.
- **A large manual adjustment waits for a second super admin.** With
  `wallet.manualAdjustmentApprovalThreshold` unset, every manual adjustment applies at once, as
  before. With it set, an adjustment, credit or debit, whose amount priced into the exchange-rate
  pivot currency is strictly above the threshold is written as a `pending` manual credit or debit
  that moves no balance, and answers `pending`; one at or below applies at once. The threshold is
  read in the pivot currency and is checked per request: several requests below it are not added
  together, and neither is a series over time. The decision needs a rate, so with the threshold set
  a request that cannot be priced is refused with `WalletReferenceRateUnavailableError` and nothing
  is written. `requestedBy` on the row is the admin who asked, and the idempotency key behaves as
  for an applied adjustment. Approval takes the row lock, applies the balance move once, stamps
  `balanceAfter`, completes the row and emits `wallet.manual_adjustment.created`, so a listener sees
  an applied adjustment exactly once however it was applied. An approver who is the requester is
  refused with a conflict in the service, not only in a UI, and so is a row that records no
  requester; a debit the balance no longer covers is refused and the row stays pending. Rejection
  closes a pending row as `rejected` and moves nothing; the requester may reject their own, since
  that only cancels. A row decided already answers a conflict, except that the admin who decided it
  repeating the same decision gets the existing result and changes nothing. The row's `reviewReason`
  holds the requester's reason while it is pending and the rejecting reason once rejected; the
  requester's reason stays in the `wallet.manual_adjustment.requested` audit row. The three steps
  are audited and emitted as `wallet.manual_adjustment.requested`, `.approved` and `.rejected`, each
  in the transaction that makes the change, and the three routes under `/wallet/manual-adjustments`
  (the pending list, `{transactionId}/approve` and `{transactionId}/reject`) need a super admin. A
  held or rejected row never appears in the player's own history, so the staff reason is not shown;
  staff histories show every status. A reconciliation finding can be resolved as credited only by a
  manual credit that is completed, and the ledger invariant counts a hand-settled withdrawal or swap
  only through a completed manual credit. While a held row waits, it keeps the ledger invariant
  baseline of its wallet and currency from moving past it, as any non-final row does, so decide held
  rows promptly.
- **Admin actions are guarded and audited.** The guard is the first line of the handler. A manual
  adjustment, an approval, a rejection, a hold, a catalog edit and a resolved finding each write an
  audit entry naming the actor and the reason.
- **The webhook path resolves the verifier and the adapter from the same provider entry,** and
  fails closed when either is missing.

## Deposit turnover requirement

An opt-in rule (ADR-0065): money credited to a player must be wagered a set number of times, valued
in the pivot currency, before it can leave by withdrawal or by a gift, rain or donation. It is off
while `wallet.turnover.multiplier` is zero. Then no hook writes or checks it, the pricing job is not
scheduled, and the player read routes answer `enabled: false` with nothing in them. The staff reads
still show the stored requirement and entries, with `enabled: false`. Stakes, settles and reversals
are not recorded while it is off, so an operator turning it back on clears the open requirements
first.

- **Config.** `wallet.turnover` holds the multiplier; `creditTypes` (deposits by default) names the
  credits that add a requirement; `productPercent` is the share of a real stake that counts, full for
  casino, live casino and sportsbook and none for pvp by default; `countAtSettle` lists the products
  that count when their round settles (sportsbook by default); `dustThreshold` is the remainder at or
  below which nothing is locked; `pricingCron` schedules pricing; `lockedMessage` is the refusal text
  shown to players. `wallet.transferCredits` decides how a gift, rain or donation credit lands.
- **What adds a requirement.** Each credit of a kind in `creditTypes` adds the multiplier times its
  pivot value at credit time, once per credit. A gift, rain or donation adds one only when it lands
  as cash. Each real stake adds its pivot value times the
  product's percent; only the part of the stake not paid from bonus funds counts. A stake with no
  pivot rate counts nothing. A stake counted at bet time is stamped with at most what was left of the
  requirement, unless an entry is pending; a reversal takes back that stamp. A stake of a product in
  `countAtSettle` keeps its full share as its stamp and adds all of it when its round settles, so
  progress can pass the requirement; the next credit drops that surplus. A reversal after such a
  credit, or of a stake counted while an entry was pending, can then take back more than the stake
  still counts for. Play past a met requirement is not banked. The requirement applies to a
  restricted or self-excluded player too, until staff clear it.
- **Pending entries.** A credit with no pivot rate is still credited. Its entry waits as pending and
  is priced at the first rate available, by the pricing schedule and at each withdrawal request, each
  in its own transaction, so a price found at a refused withdrawal stays. The scheduled run looks
  each pending currency's rate up once, visits only players holding an entry it can price, and
  prices each player's entries in one statement. One player's failure is logged with the player id
  and the error name and does not stop the others. While any entry is pending the requirement
  counts as unmet. An entry is append-only: a database trigger refuses any change but its pricing
  and its clear details, each set once, and its move from pending to counted or cleared, and
  refuses a delete.
- **What it refuses.** A withdrawal request and a gift, rain or donation debit are refused whole
  while more than the dust remains or an entry is pending. The refusal carries the figures, so a
  client can show what is left. It is checked after the bonus lock, so bonus-locked money answers
  first. It does not refuse a swap (the bonus lock still applies to it), a bet, a loss, a fee, an admin
  debit, a correction, or approving a queued withdrawal, which was debited when it was requested.
- **Balance reads.** `locked` is the stricter of the turnover lock and the bonus lock: the whole
  balance while the requirement is unmet, otherwise the bonus lock. `bonusLocked` is the bonus lock
  alone. Neither is summed with the other. The `WalletCommands.movableFunds` port names the lock in
  force as `lockedBy`, `turnover` over `bonus`, and leaves it out when nothing is locked.
- **Routes and permissions.** A player reads their own requirement and its entries. Staff read a
  player's requirement and entries, clear it with a reason, and read and update the per-product
  percents, which override the config for stakes placed after the change. The view, clear and update
  rights are separate permissions. Compliance Manager and KYC/AML Officer hold read-write on both
  resources by default; several other default roles hold read only.
- **Staff clear.** A clear zeroes the requirement and its progress, marks the live entries cleared,
  and writes an audit row and an event in the same transaction. A stake placed before the clear
  neither counts toward a later requirement nor is taken back from it: only stakes and reversals
  after the player's last clear count. An event also fires when a write meets the requirement.
- **Transfers between players.** With `transferCredits` set to cash, a caller that moves money
  between players first calls the wallet's `lockWallets` with the sender and every recipient, which
  locks their wallet rows in one order. Two transfers in opposite directions then queue instead of
  deadlocking. A custom binding without it has no safe order for that caller.
- **Grant conversion.** The bonus module's super-admin route turns live gift, rain and donation
  grants into real cash, with a requirement equal to the wagering each still owed. Queued (pending)
  grants convert too, including for a player who could not have activated one, and can no longer be
  activated once converted. It answers a conflict,
  `turnover_disabled` while the requirement is off and `wallet_unavailable` when the process has
  no wallet commands bound. A grant whose conversion fails stays live, is logged with its id, and
  is listed in `failed` with a reason (`credit_refused`, `replay_mismatch`, `invalid_amount` or
  `failed`); the batch goes on. A grant that pays no cash completes with no requirement. A
  grant with an open bet is skipped and counted, not converted. Each grant converts in its own
  transaction, and a dry run writes nothing. A pass pages by grant id: each call returns a
  `nextCursor`, which the next call passes as `after`. The pass is finished when `nextCursor` is
  null. Grants skipped for an open bet are not revisited in that pass, so `remaining`, which counts
  queued grants too, can still be above zero; a later pass converts them.
- **Rollout.** Turn the multiplier on only after every instance runs this release, because an older
  instance applies no gate. The wallet logs a warning at boot when `transferCredits` is cash but some
  transfer kind carries no requirement.

## Upgrading past the removed `tip` type

This release removes the `tip` transaction type. The wallet migrate refuses a database that still
holds `tip` rows, since ledger rows are immutable: reset a development or test database before
upgrading, and keep a database holding real money on the previous release. Run the migration with
the previous app version stopped, because the enum rebuild rewrites `wallet_transaction` under an
exclusive lock.

Migration 0051 rewrites every table with a column on `wallet_transaction_type`, in any schema
(the ledger and any copy of it a consumer keeps in another schema), and its indexes twice (enum to
text and back), so it takes time and disk in proportion to those tables' size, and every read and
write of them waits for it. The `tip` refusal counts rows in all of those tables. Plan a
maintenance window on a large ledger. The wallet migrate sets
`lock_timeout = '5s'` per migration, so a migration that cannot get its lock within 5 seconds fails
the deploy and rolls back instead of queueing traffic behind it; rerun it once the table is quiet.
