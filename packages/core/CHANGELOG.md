# @openora/core

## 1.0.0-rc.0

### Major Changes

- 2f76948: Swaps are now written to the audit trail, compared exactly, and bindable to the player who asked for the quote.

  - A settled swap records `wallet.swap.completed` and a returned hold records `wallet.swap.refunded`, each in the same transaction as its ledger rows. Until now a swap moved two balances with no audit row at all.
  - The idempotent-replay check compares amounts with `moneyEquals` instead of `Number()`. Two 18-decimal amounts that collapse to the same double used to pass as the same swap.
  - A fill the vendor reported without a usable amount records `wallet.swap.fill_rejected` with the raw amount it sent, so a desk has something to work from on the one path where a hold is stranded.
  - The insufficient-balance check and the fill-amount guard use exact decimal comparison. A vendor fill amount that is not a money string now reads as "no fill" and leaves the swap `processing`, instead of reaching the ledger.
  - **Breaking:** `SwapAdapter.getQuote` and `SwapAdapter.execute` receive `userId`. A desk can bind its quote to the player and refuse it from anyone else. An adapter that only _implements_ the port keeps compiling and may ignore the field; anything that _constructs_ those inputs - an overlay calling a swap adapter directly, a test fake asserting on the input object - has to pass `userId`.
  - `SwapService` now takes an `audit` dependency. Anything constructing it outside the wallet plugin has to pass an `AuditWritePort`.

### Minor Changes

- 7abcc4e: Accepting an admin invitation now creates the account: `iam.invitations.accept` takes `{ token, name, password }` (breaking) and provisions the user, credential and invited role in one transaction. Invitation creation emits `iam.invitation.created`, and both invitation events land in the audit log under resource type `invitation`.
- 309bccb: Adds the `openora-audit-copy` bin: copies the legacy `audit_log` of a main database into the chain's own database byte-equal and resumable, installs a fence that refuses later inserts into the old table, verifies the copied chain, and can roll the switch back while the audit database holds no row the main one lacks.
- 407903e: `cms.banner.image.deleted`, `cms.banner.configuration.deleted` and `cms.banner.image.set` now carry `droppedImageUrls` - image URLs no remaining banner image row references after the mutation, so a consumer that owns the object storage can clean the objects up. Additive: the field defaults to `[]`, and `EventBus` now parses inbound payloads so a queued pre-upgrade envelope also reaches handlers with the default applied.
- c654768: A service that does not run chat can now write to chat through the transactional outbox instead of a chat service call, so its own commit never waits on, or fails because of, a chat write.

  New optional `CHAT_CONTEXT_ROOM_COMMANDS` port, and the `OutboxChatContextRoomCommands` binding for it. A module that owns a context room (a match, a table) asks chat to ensure it, close it or post a system event in it, in the same transaction as its own state change. The commands travel as the new `chat.context_room.command_issued` event, and chat applies each keyed on the caller's ids (`roomId` for the room, `messageId` for a post), so a redelivery changes nothing. Commands are not applied in issue order: one chat cannot apply yet, such as a post for a room that has no ensure applied, is redelivered and dead-lettered after its last delivery. `ensureRoom` takes an optional `roomId` so a caller can name the room it creates.

  `ChatSystemWriter` gains an outbox binding, `OutboxChatSystemWriter`, that writes the new `chat.system_message.upserted` event. A system card is keyed on the caller's `messageId` and carries a `version` (`CHAT_SYSTEM_MESSAGE_VERSION`), so a late or redelivered post never reverts a settled card. `chat_message` gains the `version` column.

  New `CHAT_TRANSFER_CHECK` port with `checkChatTransfer`, and `CHAT_BLOCK_READER`. The transfer check reads every chat-side fact a money transfer rests on (command enabled, actor may post, send policy, blocks with the counterparts) in one call on the caller's transaction, and fails closed with `chat_unavailable` when chat cannot answer. A transfer is also refused when the command limits cannot be read. A `context_send_denied` verdict carries the room's `contextRef`, so a caller can apply its own per-context rule before the policy's reason.

  Block and friendship events are published through the outbox, in emit order.

  `ChatBlockWriter` and `CHAT_BLOCK_READER` gain `getBlockerIds(userId)`: the ids of the users holding an active block on `userId`. Ignores are not included. A partial index on `chat_user_block (blocked_id) WHERE removed_at IS NULL` backs the lookup.

  `event_outbox` gains a nullable `seq` column filled from a new sequence, and the relay claims `ORDER BY occurred_at, seq NULLS FIRST`, so events written in the same millisecond are published in insert order. `occurredAt` stays the wall-clock time of the emit. The column and its default are added without rewriting the table, so a deploy does not stall inserts. Rows written before the deploy keep a null `seq` and sort first.

  **Breaking:** `ChatBlockWriter` gains the required `getBlockerIds`. A custom `CHAT_BLOCK_WRITER` binding has to implement it.

  **Breaking:** ensuring a closed context room adds nobody: it returns the room as it is and no longer adds the members it is given. Kept at `minor` per the pre-1.0 convention that breaking changes ship in a minor with a callout.

  Migrations: chat `0022` adds `chat_message.version`, chat `0023` adds `chat_user_block_blocked_idx`, outbox `0004` adds the `event_outbox_seq` sequence and a nullable `event_outbox.seq`, outbox `0005` sets the column default to the sequence.

- 77b5eb8: A service that does not load chat can now read chat's blocks and run chat's transfer check over the signed internal API, so it needs no chat module and no chat tables.

  New `chat-remote` plugin (`@openora/core/engagement/plugins/chat-remote`). With `CHAT_SERVICE_URL` set (the chat service's private origin; `CHAT_SERVICE_NAME` names it, default `chat`) it binds `CHAT_BLOCK_READER` and `CHAT_TRANSFER_CHECK` to a client of the chat service, with a 500ms timeout and no cache. Unset, it binds nothing. In production the URL must be https unless `CHAT_SERVICE_ALLOW_HTTP=true`. Neither read is ever answered from a guess: a block read that cannot be answered throws a 503 `SERVICE_UNAVAILABLE`, and a transfer check that cannot be answered refuses the transfer as `chat_unavailable`.

  The chat service serves the reads at `POST /internal/v1/chat/blocks/{excluded,blocked,blockers}` and `POST /internal/v1/chat-commands/transfer-check`, to the `SERVICE_NAME`s listed in `CHAT_BLOCK_READER_CALLERS` and `CHAT_TRANSFER_CHECK_CALLERS`. A caller not listed gets 403, and while a list is unset every caller is refused. The transfer check answers on a transaction of its own, so a remote caller does not hold the block locks the local binding holds until its transaction commits: a block committed after the answer and before the caller's money commits is not seen. Tip and transfer commands must move money through the new `guardChatTransfer(port, tx, input, commit)` from `@openora/core/contracts`: it checks, runs `commit` (the caller's debit and ledger rows on its transaction), checks again, and throws `ChatTransferRefusedError` on a refusal or a counterpart blocked since the first check, so the caller's transaction rolls back. That narrows the window to the time between the second answer and the commit; it never closes fully without a lock shared across the services.

  The chat plugin now refuses to boot while `CHAT_SERVICE_URL` is set, so a process never binds the chat ports twice. Run chat-remote in a process that leaves chat out.

  `player-management` no longer `dependsOn` chat. It requires the `CHAT_BLOCK_READER` port, which the chat module or `chat-remote` binds, so a split can leave chat out of a service that runs player-management. `social` and `chat-commands` still `dependsOn` chat.

  A chat service on a database of its own now reads admin grants from the service that owns iam. That service serves `POST /internal/v1/iam/admin-permissions/{grants,super-admin}` to the `SERVICE_NAME`s in `ADMIN_PERMISSION_CALLERS` (unset refuses every caller), and the chat plugin binds `ADMIN_PERMISSION_RESOLVER` to a client of it when `IDENTITY_SERVICE_URL` is set. Nothing is cached on the chat side, and a failed call refuses the request. The chat plugin now `dependsOn` iam so its binding is the later one. `AdminGuard` reads the player id on a denial through `ACCOUNT_READER` when it is bound, so a service without a `player` table no longer logs a failed lookup.

  Chat on a database of its own no longer asks the database-backed `PLAY_ELIGIBILITY` whether to withhold a room invite, since that port reads tables its database does not hold. With `IDENTITY_SERVICE_URL` set it relies on the fresh `excluded` flag of the account read, which mirrors `checkPlay`, and a failed read refuses the invite. `AccountReadOptions` gains `playEligibility` (also `accounts.input.playEligibility` on `POST /internal/v1/identity/accounts`): a `getAccounts` read that sets it also folds a `PLAY_ELIGIBILITY` an overlay rebinds into `excluded`, asking the bound port for each player account core's own check admits (resolved at call time, at most 8 accounts at once), so a stricter rule on the identity service reaches split-chat invites. It implies `fresh`, and only the invite checks set it: every other read, searches and username lookups included, keeps core's own `excluded` and never calls the port, so a port that throws cannot fail them. A custom `AccountReader` binding must honour the option.

  **Breaking:** the chat plugin now `dependsOn` iam, so a plugin list that loads chat without iam no longer boots. Add iam to the list (a chat service on its own database loads it routeless).

  **Action required** for a chat service on a database of its own: set `ADMIN_PERMISSION_CALLERS` on the service that serves iam to include the chat service's `SERVICE_NAME`, and serve iam from the same service as identity (the one `IDENTITY_SERVICE_URL` points at). Without it every admin check on chat is refused.

  The chat account closed and reopened jobs run on separate queues and retry, so they can arrive out of order. Each now reads the account fresh through `ACCOUNT_READER` and acts on its state now: a close applies only to an account that is missing, inactive or has the status closed, a reopen only to an active one that does not, so a closed account moved to suspended gets its rooms back. Each job reads the account before its transaction, so the read (an HTTP call on a split service) holds no connection or lock, then writes under a lock on the user, so a close and a reopen of one account never interleave. It reads again after commit and, when the account changed in between, applies the other job's writes, so the last job to write ends on the account's state now. A failed read retries the job.

  `Account.player` gains `accountClosed`, true only for the status closed (`closed` stays true for suspended or closed, as social reads it). It is optional on the wire so a reply from an older identity service still parses; chat then reads `closed` in its place. An `AccountReader` an overlay binds should set it.

  `GET /chat-command/mention-search` is now limited to 30 searches per 10 seconds per user (429 beyond that), since a typed query reads usernames across all players. The counter lives under the new `RATE_LIMIT_KEYS.CHAT_MENTION_SEARCH` (`'chat-mention-search'`, from `@openora/core/contracts`): an overlay that serves its own mention route limits it under the same key to share the count.

  A manifest that names `chat-remote` with `CHAT_SERVICE_URL` unset now fails the boot with "set CHAT_SERVICE_URL".

  New exports: `playerIdsOf` and `PlayerIdsLogger` from `@openora/core/contracts`, `ADMIN_PERMISSION_ROUTES`, `AdminPermissionWire`, `CHAT_BLOCK_READER_ROUTES`, `ChatBlockReaderWire`, `CHAT_TRANSFER_CHECK_ROUTES`, `ChatTransferCheckWire`, `guardChatTransfer`, `ChatTransferRefusedError`, `AllowedChatTransfer` from `@openora/core/contracts`, and `parseInternalCallers`, `internalProcedureFor` from `@openora/core/server`.

  No migration.

  Release order for a split deployment: ship identity and chat from the same release. An identity service older than this one drops the `playEligibility` flag, so a stricter play rule an operator binds would not withhold chat invites until both run this release.

- 97591b1: Enforce the country rule on every sign-in path and audit each denial as
  `compliance.geo.access_blocked`. Password login (including the 2FA challenge it hands off to),
  email-code verification and phone OTP login refuse a blocked country after the credential is
  proven, with `FORBIDDEN` / `data.code: 'GEO_BLOCKED'`; `admin` accounts are exempt so staff keep
  backoffice access. `GET /compliance/geo-check` is throttled per IP (60/min) and audits a denial
  once per IP and country per hour.

  **Breaking:** `GeoCheckCommands.checkRegistration` is renamed `checkAccess` (same signature). A
  consumer binding its own `GEO_CHECK_COMMANDS` renames the method; callers of the built-in
  compliance binding need no change.

- 15817b8: Auto-withdrawal thresholds, the daily amount cap and the large-amount heuristic are now read in the fx pivot currency (`exchangeRate.pivot`, `USD` by default) instead of compared raw against whatever currency the withdrawal is in.

  One `cryptoThreshold` serves every crypto asset, so a raw comparison made its meaning depend on the coin: a threshold of `1` written with a stablecoin in mind let `0.4 BTC` auto-approve. The daily amount cap summed trailing payouts across currencies as if they were one unit. The withdrawal is now converted once through `EXCHANGE_RATE_READER`, outside the advisory lock, and every comparison is exact decimal instead of `Number()`.

  Each auto-approved payout stores its pivot value in the new `wallet_transaction.auto_approval_pivot_amount` column, and the daily amount cap sums those stored values. A rate move after approval cannot shrink what a player already withdrew, and no rate is read while the per-user lock is held.

  The `wallet.withdrawal.auto_approved` audit row now carries `pivotAmount` and `pivotCurrency`. `threshold`, `dailyCapAmount` and `cumulativeAmountUsed` are in that pivot currency; `amount` and `currency` stay the raw request.

  **Behaviour change:** `fiatThreshold`, `cryptoThreshold`, per-player `auto_withdrawal_rule.threshold` and `autoWithdrawal.dailyCapAmount` are pivot amounts. A threshold configured in coin units reads as a tiny pivot amount after upgrade, so withdrawals route to manual review until an operator re-enters it - the safe direction. When no rate is available for the withdrawal's currency, or the fx module is not loaded, a withdrawal in any currency other than the pivot is not auto-approved; one already in the pivot needs no rate and is still evaluated.

  Auto-approvals written before the upgrade have no stored pivot value. While a daily amount cap is configured, a wallet with one in its trailing 24 hours routes to manual review until it ages out, and `cumulativeAmountUsed` is recorded as `null` rather than a partial total.

  The review-queue `large_amount` tag still compares the raw amount; it is a display hint, not a decision.

- 4064ddd: New optional `DEPOSIT_HOLD_POLICY` port. When an operator binds it, an attributed on-chain deposit the policy returns a reason for is recorded as `on_hold` with that `reviewReason`, moves no balance, and files a `held_deposit` reconciliation finding in the same transaction. The policy runs inside the crediting transaction under the player's deposit lock, so a limit read on `tx` counts every deposit committed before it. A throw rolls the credit back and the webhook fails, so the vendor redelivers it. A redelivered held deposit is never credited, even if the policy would now let it through.

  A held deposit emits the new `wallet.deposit.held` event, which the notifications module turns into an in-app notification and an always-sent `depositHeld` mail.

  A `held_deposit` finding closes only through two new resolution outcomes:

  - `released` credits the held row itself after asking the policy again; it is refused with `DepositStillHeldError` while the policy still names a reason. The row turns `completed` with `reviewedAt` set, and the deposit limit window now counts a deposit from `coalesce(reviewedAt, createdAt)`, so a released deposit counts when it reached the balance.
  - `refunded` requires the refund `amount`, `txHash` and `destinationAddress`, moves the row to the new terminal `refunded` status, and records all three in the resolution note and the audit row.

  `dismissed` and `credited` are refused for a `held_deposit` (`ReconciliationOutcomeNotAllowedError`).

  `refunded` is allowed only for `held_deposit`, `missing_deposit` and `unattributed_deposit`; an `amount_mismatch` or `currency_mismatch` the player was already credited for is refused. Refunding a `missing_deposit` writes a terminal `refunded` deposit row keyed on the vendor id, so a later vendor redelivery replays it instead of crediting it (no balance, no events, no limit check); it is refused with `DepositAlreadyOnLedgerError` if the webhook credited the deposit first. Every refund also writes a `wallet_refunded_deposit` row keyed on (provider, vendor transaction id), whatever the finding kind: a later webhook for that transaction credits nothing, no new deposit finding is filed for it, and refunding or crediting it again from any other finding is refused with `DepositAlreadyRefundedError`. Refunding a deposit already on the ledger (other than a held one) is refused with `DepositAlreadyOnLedgerError`, and a finding with no vendor transaction id cannot be refunded. The audit row records `refundDestinationDiffersFromSource` (`null` when the vendor never reported a source address).

  Every refund must equal the finding amount, the gross that reached custody (the chain fee is paid out of it), else `ReconciliationRefundAmountError`. A refund to an address other than the reported sender needs a `note` saying why, else `ReconciliationOutcomeNotAllowedError`.

  Every move of one vendor deposit's money (the webhook credit, and an admin `credited`, `released` or `refunded` on a deposit finding) takes a transaction-scoped advisory lock on (provider, vendor transaction id), so a refund and a credit of the same deposit cannot both commit.

  Resolving a deposit finding (`missing_deposit`, `unattributed_deposit`, `amount_mismatch`, `currency_mismatch`) as `credited` no longer takes a `transactionId`: the resolve itself credits it as a `completed` `deposit` row keyed on the vendor id, which the deposit-limit window counts. The hold policy runs before any write and refuses with `DepositStillHeldError`. The owner is the ledger row's wallet (an `amount_mismatch` credits only the shortfall) or the deposit address owner, otherwise the optional `userId`; a `userId` that disagrees with the address owner, or none for an unattributed deposit, is refused with `ReconciliationAttributionError`. Every other finding kind still closes as `credited` against an existing matching `manual_credit`.

  New optional `sourceAddress` on the `deposit` `PaymentWebhookEvent`; reconciliation findings store it in the new `source_address` column.

  `PLAY_ELIGIBILITY.isRestricted(userId, tx)` now reads the player row `FOR SHARE` when given a transaction, so a self-exclusion or cooling-off landing mid-way waits for the wager, payout or credit it gates to commit instead of slipping in between the check and the money movement.

  New optional `PaymentAdapter.withdrawalDecimals(currency, network)`. When a binding implements it, `withdraw` refuses an amount or fee with more fractional digits than the network pays out with `WithdrawalPrecisionError` (`BAD_REQUEST`), before any debit. `UnsupportedNetworkError` is now exported from `@openora/core/wallet/server` so a binding can refuse a pair it cannot pay out with the same `BAD_REQUEST`.

  **Breaking:** resolving a deposit finding as `credited` with a `transactionId` is now refused with `ReconciliationOutcomeNotAllowedError`; send no `transactionId` and the resolve credits the deposit itself. Resolving any finding as `credited` or `released` now requires a super admin (`FORBIDDEN` otherwise), as `manualAdjustment` does; `dismissed` and `refunded` keep the `wallet-reconciliation` `resolve` permission. A refund for less than the finding amount, or to an address other than the sender without a note, is now refused. Kept at `minor` per the pre-1.0 convention that breaking changes ship in a minor with a callout.

  Unbound, deposits behave as before: every attributed deposit is credited and a deposit-limit breach is only flagged.

  Migrations: `0030` adds `held_deposit` to `wallet_reconciliation_finding_kind`, `0031` adds `refunded` to `wallet_transaction_status`, `0032` adds `wallet_reconciliation_finding.source_address`, `0033` adds `wallet_refunded_deposit`.

- 706bd51: Persist a player's display decimal places. `player.display_decimal_places` (nullable, 0-18) is
  returned as `decimalPlaces` on `GET/PUT /profile/display-currency` and set through the new
  `PUT /profile/display-decimal-places` (audited as `player.display_decimal_places.set`); `null`
  clears the pick. React: `useSetDisplayDecimalPlaces` from `@openora/core/pam/react`. Presentation
  only - the value never rounds a stored or submitted amount.
- 38364b2: The exchange-rate module now keeps its configured currencies warm instead of leaving a
  hot-path caller (the RG limit gate, rank accrual, a social transfer, or anything else
  converting inside a locked transaction) to hit the vendor synchronously once a rate goes
  hard-stale. A new schedule refreshes every crypto currency the operator lists plus every
  displayed fiat currency roughly every 30 seconds, so a request only ever reads a fresh row
  from the cache.

  A failed vendor call previously cooled down for exactly `providerTimeoutMs`, so a vendor
  outage added a full timeout stall to every call for as long as it lasted. The cooldown is
  now its own `exchangeRate.failureCooldownMs` config knob, defaulting to 30 seconds -
  independent of and longer than the timeout, so an outage fails fast from the last-known
  row instead of waiting out the vendor on every request.

  `useExchangeRate`/`useExchangeRates` now set `staleTime: 60_000` and
  `refetchOnWindowFocus: false`, matching the reader's own fresh window - a remount or a tab
  refocus inside that window no longer re-fetches a rate that hasn't changed server-side.

- 38c227c: The wallet reconciliation cycle now holds the ledger against what other services said it should hold, and reports every gap as a finding. The two ledger kinds stay open until a super admin dismisses them; the other four close themselves once the condition clears, audited as the system. None of the checks moves money. One that fails is logged while the rest of the run goes on, and the run's alert names it in the new optional `failedChecks` field of `wallet.reconciliation.alert`.

  - `ledger_request_mismatch`: a Ledger API request whose answered transaction is missing, or differs in type, currency, key, amount or player. `ledger_api_request` now records the `user_id` and `amount` each request moved; rows from before stay null and skip those two comparisons.
  - `ledger_unrequested_transaction`: a bet, win or reversal keyed by a provider with no request under its key, counted only from that provider's first request on, so its legacy rows are never flagged.
  - `play_eligibility_drift` and `rg_limits_drift`: the ledger projection is behind its owner's version, or differs from it at the same version. Identity and compliance provide the new sealed `PLAY_ELIGIBILITY_SOURCE` and `RG_LIMITS_SOURCE` ports; without them the check is skipped. A projection still ahead of its owner with another state, once the owner is read again, is drift too. A player behind is caught up from the owner's snapshot; one off the owner at its own version, or still ahead, is re-published through the owner's own writer, at most a page of successes in twice that many attempts a cycle; the rest wait for the next cycle, counted in the alert's new optional `projectionRepairsDeferred` field, which raises the alert on its own. The finding closes the next cycle that finds them in step; a drift that returns after its finding closed or was dismissed is filed again. Both source ports gain `snapshots(userIds)` and `repair(userIds)`, which returns the players it could not re-publish.
  - `outbox_relay_lag` and `event_dead_letters`: the oldest unrelayed outbox event is older than `wallet.reconciliation.outboxLagAlertMinutes` (default 5), or the broker's dead-letter streams hold more than `wallet.reconciliation.deadLetterAlertThreshold` entries (default 0). One finding per incident, never one per event, closed once the backlog clears; a lag finding dismissed while the outbox is still stuck is filed again. `MessageBrokerAdapter` gains an optional `deadLetters()`, returning the count and the newest dead letter, implemented by the Redis Streams broker.

  Each check that files anything raises one `wallet.reconciliation.alert` per cycle, in the transaction that files its first finding; an event pipeline incident also raises one straight on the broker, best effort, so it alerts twice when the outbox is healthy. The six kinds are new values of `WALLET_RECONCILIATION_FINDING_KINDS`; the wallet migration adds them to the finding kind enum, two nullable columns and an index on `ledger_api_request.created_at`.

- 88fc9f9: Deposit, withdrawal and manual-adjustment rows on `wallet_transaction` now record their value in the player's reference currency: four new nullable columns, `reference_currency`, `reference_amount`, `reference_rate` and `reference_rate_as_of`. The value is written once with the row and never recalculated. Existing rows and other row types stay `NULL`; nothing is backfilled.

  The reference currency is the currency of the player's deposit limit, else of their wager limit, else the new `wallet.defaultReferenceCurrency` config field (`USD` when absent). A row already in the reference currency is recorded at rate `1`.

  `RgLimitsPort` gains `referenceCurrency(tx, userId)`. A custom binding of `RG_LIMITS` must implement it; returning `null` falls back to the config default.

  The admin transaction list (`AdminWalletTransaction`) gains a nullable `reference` object with `currency`, `amount`, `rate` and `rateAsOf`. The player-facing schema is unchanged. The manual-adjustment audit row carries the same object.

  **Behaviour change:** a deposit, withdrawal or manual adjustment in any currency other than the reference currency now needs a fresh rate from `EXCHANGE_RATE_READER`. Without one, a withdrawal request, a deposit request and a manual adjustment answer `503` (`WalletReferenceRateUnavailableError`) and write nothing. A deposit webhook credits nothing and answers an error so the vendor redelivers it; a redelivery of an already-credited deposit needs no rate. An install with no rate provider bound can only move money in its reference currency.

- 22fed25: New admin permission resources that split asking for a sensitive action from approving it: `kyc-override-request` / `kyc-override-approval`, `bonus-grant-request` / `bonus-grant-approval` and `treasury-rebalance-request` / `treasury-rebalance-approval`. A request resource holds the single `request` action; an approval resource holds `view` (see the pending queue) and `approve`. They are separate resources because a role's matrix cell is a level, and a level always carries every action of its resource, so one resource could not give a role "request" without "approve".

  The built-in `admin` role holds all six. Among the seeded roles, the Super Admin holds the three approvals and nobody else does. Requesting is granted to Customer Support Agent, Support Manager and Compliance Manager (KYC override), to Customer Support Agent, Support Manager and VIP Manager (bonus grant), and to Payments Manager and Finance / Accounting (treasury rebalance). Core enforces the pair in one place, and only when asked: with the new `kyc.requireApprovalForDirectOverride` platform config set to true, its own immediate `overrideKycStatus` and `bulkApproveKyc` also require `kyc-override-approval:approve`, so a role that may only request an override cannot apply one directly. It defaults to false, so nothing changes for an operator that does not set it. Every other action is gated by the overlay that owns it.

  An existing database does not get these grants on upgrade. Role grants are reference data written by `seedRoles`, and no migration carries them, so move an action onto the new resources only after granting them: re-run `seedRoles`, or call `iam.setRolePermissions` for each role with its current grants plus the new ones. Custom roles get no grant either way.

- 71627a2: The money modules can now run in a service of their own, and the platform modules reach them through ports.

  New `money-remote` plugin (`@openora/core/money-remote/plugin`). With `MONEY_SERVICE_URL` set (the money service's private origin; `MONEY_SERVICE_NAME` names it, default `money`) a process drops the money modules and every module that `dependsOn` one, and `money-remote` binds `WALLET_READER`, `EXCHANGE_RATE_READER`, `ADMIN_WALLET_REPORTING`, `ADMIN_GAME_REPORTING`, `MONEY_REPORTING`, `PLAYER_RANK_READER`, `PLAY_ELIGIBILITY_PROJECTION` and `RG_LIMIT_LEDGER` to a client of the money service over the signed internal API. Unset, it binds nothing. In production the URL must be https unless `MONEY_SERVICE_ALLOW_HTTP=true`. The money service answers only the `SERVICE_NAME`s in `MONEY_PORTS_CALLERS`; unset refuses every caller. A remote projection write keeps a newer version the ledger already holds, and `RgRateUnavailableError` and `LedgerProjectionStaleError` reach the caller as their own class. A money service with a separate database is not supported yet: both services share one. A kept module that requires a port taking the caller's transaction fails the boot while `MONEY_SERVICE_URL` is set, and a manifest that names `money-remote` with the URL unset fails the boot.

  Platform modules (analytics, compliance, player-management, support-chat, admin-console, tag, profile) now declare `requiresPorts` (`WALLET_READER`, `MONEY_REPORTING`, `PLAYER_RANK_READER`, `ADMIN_WALLET_REPORTING`, `ADMIN_GAME_REPORTING`, `EXCHANGE_RATE_READER`) in place of `dependsOn` the money modules. The money modules read player names, ids and claim eligibility through `IDENTITY_READER` in place of the identity tables.

  The ledger projections write block-first and carry a freshness heartbeat. Where the projection is remote or `MONEY_PORTS_CALLERS` is set, the owner beats once at boot and then every `LEDGER_PROJECTION_HEARTBEAT_MS` (default 10000); a single-process install schedules nothing. Once `MONEY_PORTS_CALLERS` names a caller the ledger refuses a stake, deposit or wager when its last heartbeat is older than `LEDGER_PROJECTION_STALE_MS` (default 60000). A check logs an error once the last heartbeat is older than `LEDGER_PROJECTION_ALERT_MS` (default 30000). Set `MONEY_PORTS_CALLERS` on the money service before the owners point at it, and route stakes to it once both beats have landed (ADR-0066 rollout order). The Ledger API v1 refusal reasons gain `ledger_unavailable` for that stale case: it is never stored on the key, so a provider retries the same key after recovery; a client that matches reasons strictly must accept it. A blocked player is still refused `player_blocked` and stored. A value that is not a positive whole number of milliseconds fails the boot.

  New bin `openora-outbox-replay --since <ISO time> [--topic <topic>] [--dry-run]` republishes the outbox events written since a time, for a consumer that missed them. A time older than the outbox retention is refused.

  `IdentityReader` gains the optional `getPlayerIdsByUserIds`, `getLeaderboardNames`, `getUserContacts` and `getPlayerFacts` (each takes user ids). A custom `IdentityReader` binding must implement all four: a money module that needs one throws when it is missing.

  `GameGeoCheckPort.listGeoRulePairs` takes `{ countries?, gameIds?, source? }` in place of a country list, and each game pair carries its `source`. `PlayerTags.getActiveTagKeys` takes an optional transaction to read on.

  `BullMqJobQueue.close()` now lets every queue write and connection setup in flight settle before it closes, so a process closed right after boot no longer leaves unhandled "Connection is closed" rejections.

  Migration: wallet `0052_ledger_projection_heartbeat` adds the `ledger_projection_heartbeat` table.

- c8becc1: Two warn-level log signals for lag. `event outbox lagging` (`pending`, `oldestPendingAgeMs`) is logged by the outbox relay, at most once a minute, while the oldest unpublished `event_outbox` row is older than 60 seconds. `stream consumer lagging` (`stream`, `group`, `pending`) is logged by the Redis Streams broker, at most once a minute per stream and group, while a consumer group has more than 100 unacknowledged entries. `eventOutboxBacklog(db)` returns the same `{ pending, oldestPendingAgeMs }` for a health check.
- 625f551: The shared oxlint config (`@openora/core/oxlint/oxlintrc.json`) now enables `no-empty` as an error. It fails every empty block statement, not only an empty `catch`: `catch {}`, `if (x) {}`, `else {}`, `switch (x) {}` and a bare `{}` all error. A block holding only a comment, such as `catch { /* ignore */ }`, still passes, so the rule asks for a stated reason rather than forcing the error to be handled. Consumers extending this config fix or annotate those blocks on upgrade.
- edbe6d0: Re-KYC's cumulative-deposit trigger, the `high_roller` tag's lifetime-deposit total, and the withdrawal queue's `large_amount` tag are now priced in a single reference currency before they are compared or summed, instead of adding or comparing raw amounts across whatever currencies a player happens to hold.

  A platform with no base currency lets a player deposit and withdraw in several coins at once. `KycVerificationService.handleDeposit` used to sum only the deposits already in the player's own currency field - on a crypto-only platform with no matching wallet currency, that read $0 forever and re-KYC never fired. `WalletReader.getLifetimeDeposit` (the `high_roller` rule's input) and the withdrawal queue's `large_amount` heuristic both summed or compared raw `wallet_transaction.amount` regardless of currency - `1 BTC + 20000 DOGE` read as `20001`.

  All three now convert through the already-existing `EXCHANGE_RATE_READER` port: re-KYC sums every currency into the player's own currency field, `getLifetimeDeposit` sums into `exchangeRate.pivot` (`USD` by default, and now always the configured pivot rather than a hardcoded default), and the queue tag prices the withdrawal into the same pivot before comparing it to `LARGE_WITHDRAWAL_THRESHOLD` (previously a raw, currency-blind compare - the queue tag's own doc comment used to call this "a display hint, not a decision"; it is a decision now).

  **Missing-rate behaviour, and a breaking port change:** a compliance total must never silently undercount because one currency had no quote, and it must never fabricate a value either - a made-up total sums, compares and gets written down exactly like a real one, and nothing downstream can tell the difference. So:

  - `WalletReader.getLifetimeDeposit(userId): Promise<string | null>` - the return type changed from `string` to `string | null`. `null` means at least one currency could not be priced. Every core caller handles it explicitly and in the direction that never quietly loses the compliance signal: `high_roller` skips the evaluation and logs a warning (never assigns or removes off a guess - the tag is sticky); `basic_kyc_needed` (only asks "any deposit on file") still assigns, since `null` can only happen when a deposit exists; bonus eligibility's `isFirstDeposit` fallback treats `null` as "not the first deposit". A custom `WalletReader` implementation (or a mock) built against the old `Promise<string>` signature needs updating.
  - The withdrawal queue's per-transaction `large_amount` check has no running total to lose, so an unpriced withdrawal is flagged rather than skipped - never a silent pass.
  - `KycVerificationService.handleDeposit` never writes a `kyc_verification` row from an unpriced total: on an unpriced currency it logs an error (`logger.error` + `reportError`, naming the userId and the unpriced currencies) and returns without evaluating the threshold or moving the re-KYC watermark. The next deposit re-evaluates once rates are available again.

  `WalletReaderService`'s constructor now takes a single deps object (`{ drizzle, defaultCurrency?, exchangeRateReader?, pivotCurrency }`) instead of positional params - `pivotCurrency` is required and should be wired from `resolveExchangeRatePivot(platformConfig.exchangeRate)`, not hardcoded. `KycVerificationDeps` gains an optional `exchangeRateReader`. Both are already wired this way in their plugins.

- afa567c: Bonus offers readable by a signed-out visitor, and offer context on a player's bonuses. All additive.

  - `GET /promo/offers/public` (`offers.listPublic`): the live offer catalogue without a session, under the same eligibility predicate as the player list (a first-deposit-only offer is shown, since a visitor has not deposited). Returns only the deal - no opt-in, claim or progress fields. Throttled per IP (`RATE_LIMIT_KEYS.PROMO_PUBLIC_OFFERS_IP`, 60/min) and empty for a visitor the country rule refuses when a `GEO_CHECK_COMMANDS` provider is loaded. A refusal there is audited once per address and country per window, via the new optional `GeoCheckCommands.visitorGeoCheck` (the compliance service already implements it; a rebind without it falls back to `checkAccess`).
  - `PlayerOffer.claimed`: a deposit already turned the player's claim into a bonus, independent of how far back that grant sits in `GET /promo/grants`.
  - `PlayerGrant.offerKey` / `offerName` (and on `AdminGrant`): the offer a grant came from, null for a grant with no offer, so a grant whose offer has closed still names it.

- ea6b5e9: Each item of the admin reconciliation list (`wallet.reconciliation.list`) now carries `playerId`: the player who owns the wallet of the finding's transaction, otherwise the single owner of the issued deposit address matching the finding's address, tag and network (the rule deposit crediting uses), otherwise `null`. A consumer that binds its own `IDENTITY_READER` must implement `getPlayerIdsByUserIds` for the reconciliation list; without it the list answers an internal error once a finding on the page has an owner, and the wallet warns at boot.
- 16dbace: An on-chain deposit that reaches a player's wallet is now checked against their responsible-gambling deposit limit on both routes that can credit one: the custody webhook, and an admin resolving a reconciliation finding as `credited`. The PSP path already refused an over-limit deposit before charging; these two credited it with no check at all, so a player with a daily limit could deposit any amount on chain and nothing recorded that the limit had been passed.

  The funds are already on chain when the webhook lands, so the credit still happens, and the limit is asked after it commits, so two deposits landing together are judged against the same window rather than each against a pre-credit snapshot. A breach files a `rg_limit_breach` reconciliation finding and the usual `wallet.reconciliation_finding.recorded` audit row, so an operator can return the excess. A limit check that fails outright is logged and never blocks the credit.

  The hand-credit route needed its own check because the reconciliation poller never credits - it files a `missing_deposit` finding an admin clears with a `manual_credit`, and a `manual_credit` is a row no deposit window counts and no limit refuses. That credit is the attempted move there, where the webhook path asks with `0`. A report that cannot be written never fails the admin's resolution; it is logged.

  The finding carries the deposit's own `amount`, `currency` and `transactionId` as columns. The limit side - which limit, which period, how much of the window is used - is prose in `detail`, because the table has no metadata column; it is readable, not queryable. A retried webhook re-files a missing finding, and the finding dedup index keeps the retry from duplicating one.

  That dedup index is now `(kind, providerName, externalId)` rather than `(kind, externalId)`. A vendor reference is only unique within its own vendor, so under the old key two providers handing out the same id meant the second one's finding was silently dropped as a duplicate - for every finding kind, not only this one. The reconciliation cycle's already-reported checks match the provider for the same reason.

  A wallet loaded without `RG_LIMITS` bound now logs one warning at startup saying deposit limits are not enforced, instead of leaving every deposit route silently ungated.

  `rg_limit_breach` is a new value of `WALLET_RECONCILIATION_FINDING_KINDS`; the wallet migration adds it to the finding kind enum.

- c8f8e0e: **Breaking upgrade step for split deployments:** when the wallet and compliance run as separate services, upgrade the wallet service before compliance. An old wallet rejects a limits snapshot that contains a loss row: on the synchronous remote write, every limit change of a player who holds a loss limit (a protective lowering included) fails until the wallet is upgraded, and on the event path the whole snapshot is dropped until the boot backfill or the `rg_limits_drift` pass heals it.

  A player's daily, weekly or monthly responsible-gambling loss limit now refuses a new stake that would take the period's loss past it, on every product, the same way a wager limit does. An unsettled stake counts as lost until its win is credited, and an open sportsbook bet counts from its reserve. Wins, payouts, reversals, sportsbook confirm, settle and cancel, and replays of an accepted bet are never refused. The refusal keeps the existing shape: reason `wager_limit_exceeded` with `data.limitType: 'loss'` (the wager limit is reported when both refuse), so clients that want to tell them apart read `data.limitType`. `GATED_LIMIT_TYPES` and the `compliance.rg_limits.changed` snapshot now include `loss`. Existing loss limits bind once compliance's boot backfill or the next `rg_limits_drift` pass re-projects them, and a stored loss limit without a currency now refuses every stake until an admin sets one. See ADR-0069.

- b67c3d4: The wallet reconciliation cycle now reports swaps stuck in `processing`. A `swap_out` leg debits the player before the desk is called; if the process dies before the fill lands, or the desk reports a fill with no amount, the leg stayed `processing` and nothing looked at it again. Past `wallet.reconciliation.stuckSwapAfterMinutes` it now files a `stuck_swap` finding for a human, the same way a stuck custody sweep does. It never refunds or credits on its own, because the desk may already have filled the swap.

  `stuckSwapAfterMinutes` is a new optional knob that falls back to `stuckAfterMinutes`. Swaps need their own number because `processing` is a legitimate resting state for a swap leg waiting on an asynchronous desk fill, so the withdrawal cutoff would report every healthy swap at a desk that settles slower than withdrawals.

  The cycle also closes a `stuck_swap` finding whose leg the desk settled after it was reported, writing a resolution note. That is a report-side write only: it never touches a balance, a transaction status, or the swap itself.

  `stuck_swap` is a new value of `WALLET_RECONCILIATION_FINDING_KINDS`; the wallet migration adds it to the finding kind enum.

- 9a968b1: New admin permission resource `swap-config` (`view`, `update`) for the screen that sets a swap desk's pricing. Until now an overlay that owned swap pricing had to gate it on `wallet-asset`, so anyone allowed to edit the asset catalog could also change what players pay to swap. The built-in `admin` role and the seeded Finance / Accounting role are granted it; every other seeded role starts with no access.

  An existing database does not get the Finance / Accounting grant on upgrade. Role grants are reference data written by `seedRoles`, and no migration carries them, so moving a swap pricing screen onto `swap-config` before granting it locks that team out. Grant it first, one of two ways:

  - A Super Admin calls `iam.setRolePermissions` (`PUT /iam/roles/{roleId}/permissions`) for the role. It replaces the role's whole grant set, so send the current grants plus `swap-config`.
  - Re-run `seedRoles`. It re-asserts the shipped matrix on every seeded role: a shipped grant whose level was changed goes back to the shipped level, and a shipped grant that was removed comes back. Grants on resources the shipped matrix leaves at no access are kept.

  Custom roles get no grant either way; grant them `swap-config` before switching the screen over.

- 6184ea5: Email and SMS join the authenticator as second-factor delivery methods. All three share the one enrolment better-auth mints; a new `two_factor_method` column on `user` decides only where the code that answers a challenge comes from. `POST /identity/2fa/otp/send` pushes a fresh code to the account's registered address (also the "Resend code" action), and `GET /identity/2fa/status` reports the active method plus the masked destination. A withheld login now names the method it is waiting on, so a client can send the player to the right challenge without a second round-trip.

  **Breaking:** `Enable2faResult.totpUri` is now optional. Only the `app` method has a URI to render as a QR code, so `result.totpUri` reads as `string | undefined` downstream. A consumer that renders it unconditionally needs a null check; one that only ever enrols with `method: 'app'` (the default) still always receives it.

  - Enrolment refuses an account that already has a live second factor (`409`). A player changes method by disabling and enrolling again - better-auth's enable leg deletes and recreates the enrolment row with a fresh secret and fresh backup codes and marks it verified straight away, so re-running it in place would destroy a working authenticator the moment the call landed.
  - `email` enrolment requires a verified email address, the way `sms` already required a verified phone: `requireEmailVerification` is off by default, so an unverified address would otherwise enrol and lock the player out at the next login.
  - The pushed code is stored hashed. better-auth defaults `otpOptions.storeOTP` to `"plain"`, which parks a live second factor in `verification.value` in cleartext for the whole of its window; no route reached that endpoint before this release.
  - Every step-up now routes by the account's enrolled method, so an `email`/`sms` account can disable 2FA, rotate backup codes and change its phone number. "Trust this device" stays authenticator-only and says so (`409`) rather than failing as a wrong code: it replays a sign-in leg, and a pushed code is keyed to the challenge that requested it.
  - A send that the transport rejects answers `503` instead of `200`. better-auth wraps its send hook in `.catch` and answers success regardless, which would leave a player waiting on a code that never left.
  - The send leg has its own fail-closed rate limit and honours the 2FA lockout window, so a degraded limiter cannot turn resend into unmetered SMS spend or an unbounded guess budget.

  Consumers apply the identity module's `0012` and `0013` migrations (`pnpm db:migrate`). The column is nullable and backfilled to `app` for accounts already enrolled, so existing rows keep working.

- d9e0370: **Breaking:** `SERVICE_MANIFEST` is replaced by typed service placement. A split deployment declares its services, the one home service of every domain module and the domains it reaches remotely in code, and a process selects one of them. No service selected is the monolith, unchanged. See `docs/guides/split-deployment.md` and ADR-0071.

  New:

  - `defineExtensions(entries)` keeps the literal ids of a plugin list.
  - `defineServices(extensions, { services, placement, remote? })` checks at compile time that every domain module has exactly one home among the declared services, and returns `{ select(name), parse(raw) }`. `parse` returns `null` for an unset value and throws on a blank or undeclared name.
  - `createApp({ service })` takes the selected service, or `null` for the monolith. Core reads no selection variable of its own; the consumer's `main.ts` passes the name.
  - Infra overlays take no placement and load in every service. A selected service serves its home modules and derives the rest without routes: `dependsOn`, and the binders of required ports, control ports and the admin guard's controls.
  - `CorePluginId`, the union of the core plugin ids `corePlugins()` returns, for typing a placement over core modules.
  - `RemoteDomainSelfRefusal`, the error a plugin throws to refuse registering in a service that serves the module it would otherwise reach over a URL; the port probe of a selected service ignores it from a module that service drops.
  - `pnpm create:service <name>` adds the name to the `services` of the root `extensions.config.ts` and scaffolds a host that selects it.

  Breaking:

  - `parseServiceManifest` and `applyServiceManifest` are no longer exported from `@openora/core/server`.
  - `createApp` refuses to boot while `SERVICE_MANIFEST` is set.
  - `ModuleRegistry` has a required `service` member (`{ name, serves }`); a hand-written registry must provide it.
  - `loadPlugins` takes a `service` option, the selected service's name, which sets the `ctx.service` its plugins see.
  - Test harness: `BootTestAppConfig.service` selects a service, `TESTING_ENTRIES` lists the platform entries and `splitService` builds a split in the private `@openora/testing`; `@openora/core/testing` exports `servicesByHome`.
  - `remote` declares the domains (`chat`, `money`) a split reaches over the internal API. The domain's home service refuses its URL (`CHAT_SERVICE_URL`, `MONEY_SERVICE_URL`).
  - A service that reaches a declared domain remotely refuses to boot without its URL.
  - A selected service refuses a domain URL when that domain is not in `remote`.
  - A service home to a module that depends on a domain it reaches remotely refuses to boot, naming the module.
  - Optional ports are no longer followed when deriving a service's modules. A home module that needs an optional binder in its own service is placed beside it by the consumer.
  - The remote modules `chat-remote` and `money-remote` cannot be placed; `remote` decides where they load.
  - `CreateAppConfig.service` is required (`SelectedService | null`): a host that leaves it out fails to compile instead of booting the monolith.
  - A selected service loads, for every port one of its plugins binds, the binder the monolith resolves (the last to register it), routeless when homed elsewhere; a port whose resolved binder a remote domain dropped refuses the boot.
  - The money modules share one home service, and chat one, whether or not `remote` names the domain.
  - An infra overlay that depends on a domain the service reaches remotely refuses the boot.

  Migration:

  1. In `extensions.config.ts`, wrap the plugin list in `defineExtensions` and export `services = defineServices(extensions, { services: [...], placement: { ... } })`. Place every module each old manifest selected (named without `:no-routes`) on that service, and every other module on the service that ran it, usually your main API. Remove `chat-remote` and `money-remote` from any placement.
  2. Add `remote: ['chat']` and/or `remote: ['money']` for each domain a service reached through `CHAT_SERVICE_URL` or `MONEY_SERVICE_URL`. Keep the URL on the services that reach the domain, and unset it on the domain's home service.
  3. In `main.ts`, pass `service: services.parse(process.env['APP_SERVICE'])` or `services.select(name)` to `createApp`; a monolith host with no services passes `service: null`.
  4. In every deploy file, replace `SERVICE_MANIFEST` with that selection variable, and keep `SERVICE_NAME` and `REALTIME_NAMESPACE` as they are.
  5. Place every money module (`wallet`, `bonus`, `gamification`, `gaming`, `betting`, `exchange-rate`) on one service, and give an infra overlay that depends on one of them a placement on that service instead of `kind: 'infra'`.
  6. Drop the `:no-routes` entries: the boot derives them. Where a home module relied on an optional port's binder being listed beside it, place that binder on the same service.
  7. A hand-written `ModuleRegistry` adds `service`; tests that booted a manifest select a service through `BootTestAppConfig.service` or `splitService`.

- 6cf647d: New optional `wallet.defaultCurrency` platform config: the active currency reported by `wallet.getBalance`, `wallet.getBalances` and `WALLET_READER` for a player who has no wallet row yet. Absent keeps today's `USD`, so existing deployments see no change. A crypto-only operator sets its settlement coin so a new player is not shown a fiat balance the operator cannot fund.
- 884a08f: Two money paths that never reached the ledger now do. `GameAdapter.endRound` returns the round's outcome, so a settled round credits `win` through WALLET_COMMANDS and records `winAmount` (guarded on the round still being `active`, so a replay never pays twice). A new `SwapService` consumes the previously unused `SWAP_ADAPTER`: `POST /wallet/swap/quote` prices a pair, `POST /wallet/swap` holds the funds as a `processing` `swap_out` leg before calling the vendor and books the `swap_in` credit against the amount actually filled, and `POST /wallet/swap/webhook` (verified by `SWAP_WEBHOOK_VERIFIER`) settles or refunds an async fill. With no `SWAP_ADAPTER` bound the swap routes refuse - the resting state is unchanged.
- e5f526f: `GET /wallet/transactions` (`wallet.listTransactions`) takes server-side filters: `types[]`, `statuses[]`, `currencies[]`, `from` / `to` (ISO datetimes, inclusive; `from` after `to` answers `400`) and `search` (a transaction id prefix, or an exact provider reference or tx hash). Filters, sort and paging now apply to the whole history in SQL, so `total` always matches what the filters select. `GET /wallet/transactions/{userId}` (`listPlayerTransactions`) takes the same filters.

  The player's history now includes the bonus grants they received: a bonus, a chat gift, a rain drop or a VIP cashback grant appears as a row of type `bonus`, `gift`, `rain` or `cashback`, with the granted amount, direction `credit`, and status `pending`, `cancelled` or otherwise `completed`. The response shape is unchanged. The admin per-player list stays ledger-only.

  New read port `BONUS_GRANT_LEDGER` (`BonusGrantLedgerReader`), bound by the bonus module: `ledgerRowsQuery(userId)` returns the SQL the wallet unions with its ledger. Without it bound, the history is the ledger alone.

  **Behaviour change:** sorting by `type` or `status` now orders alphabetically rather than by enum declaration order.

- 93bb38d: Withdrawal KYC now follows the global KYC switch and two thresholds instead of demanding an approved status for every withdrawal. `global_kyc_config` gains `withdrawal_threshold` (nullable, no single-withdrawal trigger when null) and `cumulative_deposit_threshold` (default `10000`), both in the fx pivot. While KYC is enabled, a withdrawal needs an approved KYC status once the player's completed deposits exceed the cumulative threshold, or when the withdrawal exceeds the withdrawal threshold. While it is disabled, no withdrawal needs KYC. An amount or deposit currency that cannot be priced requires KYC.

  `GlobalKycConfig` (`getGlobalKycConfig`, `setGlobalKycConfig`) gains `withdrawalThreshold` and `cumulativeDepositThreshold`. `SetGlobalKycConfigInput` accepts both as optional; an omitted field is left unchanged. A change to either is audited on `compliance.global_kyc.set`.

  New port `KYC_WITHDRAWAL_POLICY` (`requiresKycForWithdrawal`), bound by compliance. `kyc.gateWithdrawals` stays the switch for the request-time check; when on, the wallet asks the policy and refuses with `KycRequiredError` before any debit. Auto-approval always asks the policy, so a player who needs no KYC can now be auto-approved without an approved status. Without a bound policy, every gated withdrawal needs an approved status, as before.

  **Behaviour change:** the catalog's `withdrawal_fee` is now charged. The player is debited the entered amount, the provider is asked to pay out the amount minus the fee, and `wallet_transaction.fee` (new nullable column) records it. An amount that does not exceed the fee is refused with `WithdrawalAmountNotAboveFeeError` (`400`). A rejection or failure refunds the full debited amount. `WalletTransaction`, `AdminWalletTransaction` and `WithdrawalQueueItem` gain a nullable `fee`.

  The `wallet.withdrawal.requested` email is now always sent, no longer gated on the player's login-and-withdrawal alert preference.

  The audit row for `wallet.withdrawal.rejected` now records `result: success` (the admin decision was carried out) instead of `failure`; `wallet.withdrawal.failed` stays `failure`.

- 2b9ec5c: A new sticky `withdrawal_lock` tag (`WITHDRAWAL_LOCK_TAG`) lets an operator hold a player's payouts, for example during an investigation, while the player can still log in. An admin places and releases it like any other tag, with a reason, and both are audited through `tag.player.assigned` / `tag.player.removed`.

  While the tag is active, `wallet.withdraw` refuses the request before any debit with `WithdrawalLockedError` (409, `data.reason: 'withdrawal_locked'`), and `approveWithdrawal` refuses a withdrawal that was already queued when the lock landed. The withdrawal stays in the queue and an admin can still reject it. Auto-approval always skips a locked player, whatever `excludeRiskFlags` is set to. Withdrawal queue items carry a new `withdrawalLocked` boolean.

  The `tag_key` enum gains `withdrawal_lock` (tag migration `0005`); run the tag seed to add the catalog row on an existing install.

- 051e00b: A Withdrawal PIN is now checked on every withdrawal, and a new payout address waits 24 hours.

  - `wallet.withdraw` takes `withdrawalPin`. With a PIN set, a missing or wrong PIN refuses the request before any debit; five wrong PINs in a row lock withdrawals for 30 minutes and mail the player. The identity module answers through the new `WITHDRAWAL_SECURITY` port.
  - A withdrawal to an address that is not in the player's address book, or was saved less than 24 hours ago, is refused with `DestinationAddressCoolingDownError` (`data.reason` is `withdrawal_address_cooling_down` or `withdrawal_address_not_saved`, with `data.usableFrom`). Auto-approval also skips such a payout. A saved address reports `usableFrom`.
  - **Breaking:** `identity.security.removeWithdrawalPin` and `wallet.withdrawalAddresses.create` now require `currentPassword`, and `totpCode` when the account has two-factor, the same proof as setting a PIN.
  - New mail templates `withdrawalAddressAdded` and `withdrawalsLocked`, new event `identity.security.withdrawal_pin.locked`, and a migration adding `withdrawal_pin_failed_attempts` and `withdrawal_pin_locked_until` to `user`.

- 4f0f8f6: New admin route `GET /wallet/withdrawals/summary` (`wallet.withdrawals.summary`) for the withdrawal review queue header: pending and on-hold counts, the queued amount per currency, and the average wait of pending withdrawals. It takes the queue's own filters minus paging, status and sort, so the figures always describe the rows the list pages through. Guarded by `withdrawal:view`, like the list.

### Patch Changes

- 9c69481: Admin transaction list accepts `search`, matching a transaction id prefix, provider reference or transaction hash (same rules as the player history search).
- 9c69481: Financial analytics (`summary`, `ggr`) now accept crypto tickers such as USDT and BCH in `currency`. The ISO 4217 check failed output validation for any crypto ledger row, so both endpoints returned 500 and the GGR trend stayed empty.
- ff64b68: Global chat history loads from a new partial index, `chat_msg_global_created_at_idx` on `chat_message (created_at) WHERE room_id IS NULL`. The query used to walk the `created_at` index and skip every room message, so it slowed down with room traffic. The unused `chat_msg_deleted_at_idx` is dropped. Chat migration `0024` builds the new index without `CONCURRENTLY`, so writes to `chat_message` wait while it builds.
- 7906a91: Validate layout slot limits and schedule shortening in CMS. Resolve scheduled banners at their time boundaries, return active scheduled configurations and slot counts in admin summaries, and add an audited operation to reorder all locale variants of the same slot together.
- 1bbfd1c: Writes the gaming admin catalogue events (tags, providers, categories, game edits, bulk changes, review) and the category membership evaluation events to the outbox in the transaction that changes the catalogue, instead of emitting them best-effort after commit. The audit record of such a change is no longer lost when the process stops between commit and emit, and a rolled-back change leaves no event. Not covered: `setGameAvailabilityInTransaction` still never emits, so its caller writes `gaming.game.availability_changed` with `emitInTransaction` on its own transaction, and `notifyGamesCreated` and `notifyGamesChanged` run after the importer has committed, so their events are durable from that point but not atomic with the import. `lobby.layout.updated` is written to the outbox in the layout replace transaction. Payloads are unchanged.
- 9e0c251: A manual KYC override to Approved now stores the `approved` status instead of `manually_overridden`, so the saved status matches the confirmation the staff member saw and the player appears under the Approved filter. The manual origin remains in the verification history and the audit entry. A player whose latest basic verification is a manual approval is still skipped by the cumulative-deposit re-KYC check, as before. Players already stored as `manually_overridden` keep that status until staff override them again. Overriding a basic tier status the player already has, when no verification row exists yet, now records the manual decision instead of returning not found. Overriding a player whose latest basic verification already has the chosen status stays a no-op, so staff cannot use it to make a vendor-approved player exempt from the deposit re-KYC check.
- 748690f: A withdrawal refused because KYC is required now writes a `wallet.withdrawal.kyc_required` audit row (actor the user, resource the player, `after` carrying `amount` and `currency`) before the unchanged `409`. The write is best-effort: a failure is logged and the refusal still returns. No funds move on this path.
- da9ce3c: A wallet debit read play eligibility, and the RG limit gate, rank, race, streak and challenge
  accrual read exchange rates, through the root pool while holding their own transaction. Each
  concurrent bet therefore needed two pool connections: once every connection was held by a
  transaction waiting for a second one, the pool deadlocked and the whole API stopped answering.

  `PLAY_ELIGIBILITY.isRestricted` and `EXCHANGE_RATE_READER.getRate`/`convert` now take an
  optional trailing `tx`, and every in-transaction caller in core passes its own. A rate read on
  a caller's transaction skips the shared in-flight dedup, and a provider quote is persisted in
  the background instead of on the caller's request. Overlays that call either port inside a
  transaction should pass their `tx` the same way.

  The pool is now sized by `DATABASE_POOL_MAX` (default 10) and waits at most
  `DATABASE_POOL_ACQUIRE_TIMEOUT_MS` (default 5000) for a free connection, so an exhausted pool
  fails the waiting query instead of hanging it forever.

- f7e003e: `rgCoolingOffLifted` and `rgSelfExclusionLifted` mails are only delivered once nothing else stops the player from playing. While a self-exclusion, cooling-off, suspension, closure or ban is still in force at delivery time the mail is skipped, and without a `PLAY_ELIGIBILITY` port it is never sent.
- 549447e: A staff login no longer tags the players who share its IP as `multi_account` and `bonus_abuser`: `getPlayerUserIdsSharingLoginIp` returns no one when the logging-in user is not a player.
- aad5261: Sportsbook sessions read play eligibility from the ledger projection, like sportsbook stakes, instead of the identity tables: opening a session, the provider session lookup and the ineligible-session sweep no longer read or lock the player row, so a money process limited to money tables can open a session. A player without a projection row is refused. A stale projection answers 503 on session open and `session_invalid` on the provider session lookup; the ineligible sweep still revokes every refused player before it fails the pass.
- c7f4305: Install telemetry (boot, heartbeat, scaffold) now goes to its own Umami website instead of the public demo's, so demo traffic stats no longer count installs as visitors. Same collector URL, same payload, same opt-outs.
- 334388a: Withdrawal audit rows are filed under the player so the player-scoped audit view and `q=<playerId>` find them. `wallet.withdrawal.approved`, `rejected` and `failed` now carry `playerId` (nullable). Approved, rejected, failed, completed, auto-approved and outcome-unknown rows use `resourceType: 'player'` with the withdrawal id in `after.transactionId`; a wallet with no player keeps `resourceType: 'withdrawal'`.

## 0.4.0

### Minor Changes

- 8dc63fd: Fold the shared oxlint config and turbo generators into `@openora/core` and stop publishing the separate `@openora/oxlint-config` and `@openora/turbo-generators` packages. Consumers now extend `@openora/core/oxlint/oxlintrc.json` and re-export `@openora/core/turbo-generators` instead of the standalone packages, and drop those devDependencies (mirrors the `@openora/core/tsconfig/*` fold).
- 17b8c9a: Single-tenant platform (ADR-0026): the `tenantId` column, RLS, the two-role
  connection split, and server-side tenant resolution are removed. Backoffice RBAC

  - a `(role x module) -> level` permission matrix with super-admin semantics. A shared offset-pagination kit (`@openora/core/contracts/kit`:
    `PageQuerySchema` + `paginated`) with list endpoints returning
    `{ items, total, page, limit }`.

  BREAKING CHANGE: `createApp` no longer accepts `resolveTenant`; `getTenantId` is
  removed. The DB has no incremental path from the multi-tenant schema - recreate
  from the new single-tenant baselines.

- 70dd6b9: Fold the shared tsconfig presets into `@openora/core` as the `@openora/core/tsconfig/*` subpath and stop publishing the separate `@openora/tsconfig` package. Consumers now extend `@openora/core/tsconfig/{base,node,node-service,nextjs,react-lib}.json` instead of `@openora/tsconfig/...` and drop the `@openora/tsconfig` devDependency.

## 0.3.0

### Minor Changes

- Fold the 10 domains (casino, cms, compliance, engagement, pam, sportsbook, wallet, iam, audit, admin-console) into the single published `@openora/core` package as subpaths (ADR-0025 phase 2). Consumers now install one package and import `@openora/core/<domain>/{contracts,schema,plugins,server,react}` instead of the per-domain `@openora/<domain>` packages, which are no longer published. First registry release of the folded layout.
