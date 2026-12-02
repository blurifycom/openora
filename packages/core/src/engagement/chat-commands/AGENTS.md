# chat-commands

Thin chat-command surface: the DB-backed command registry (`chat_command_config`) and `@mention`
autocomplete. This module never touches a wallet and never opens a `db.transaction` for money.

`gift`, `rain` and `donate` appear in `CHAT_COMMAND_TYPES` as _registry keys only_. Core owns the
configuration surface for them - whether they are enabled, their label, their limits - and owns
none of the mechanics. An operator that wants player-to-player transfers implements them
in its own overlay extension, reading this module's `chat_command_config` row through the
sanctioned read-only `/schema` subpath. Do not add the money movement back here (see "Don't").

## DB-backed command registry

Each row in `chat_command_config` holds `enabled`, `label`, `description`, and a `config` jsonb
column (`maxAmount`, `minAmount`, `maxRecipients`). `maxAmount`/`minAmount` are a single
`{ currency, amount }` pair (eg `{ currency: 'USD', amount: '1.00000000' }`), the way a
responsible-gambling limit is stated: the operator sets one amount in one currency, and an overlay
converts a transfer denominated in any other currency into that currency when it checks the limit.
A per-currency map would leave any currency without an entry unlimited, so a BTC minimum could be
walked around by sending ETH. Converting only ever decides whether a transfer is allowed - the
funds themselves are never converted, and the recipient is credited in the sender's currency.

An overlay that enforces these limits must read them through `CommandConfigSchema.safeParse`, never
through Drizzle's `$type<CommandConfig>()` alone - the column is not runtime-checked, and a row an
older deployment wrote can still hold an older shape. It must also fail the transfer closed when no
exchange rate is available, and record the rate and its timestamp with the decision.

`listCommands` filters to `enabled: true` by default. Seed data lives in `seed/index.ts`
(`seedChatCommands`). `adminListCommands` (`GET /backoffice/chat-command/commands`, paginated, all
rows including disabled) and `adminUpdateCommand` (`PATCH /backoffice/chat-command/commands/{key}`,
upserts by `key`) cover backoffice toggling and reconfiguration - both are `AdminGuard`-gated on the
`chat-command` resource (`view`/`update`), and `adminUpdateCommand` records a `chat.command.updated`
audit entry via `AUDIT_WRITER`.

## Mention autocomplete

`mention` does not go through a dedicated post route. The `@username` pattern is typed inline in a
message; `GET /chat-command/mention-search` powers the type-ahead, excluding any player the caller
has blocked or ignored via `CHAT_BLOCK_READER.getExcludedUserIds(viewerId)`. A player viewer sees
players only; a staff viewer (`admin`, `super-admin`) also sees online staff that match the query.
A player is listed only while the account is active, not self-excluded or in a cooling-off block,
not banned, and not suspended or closed, on the typed search and on the empty-query online list
alike; a hidden player is not shown to a staff viewer either. This is core account state only: an
overlay's `playEligibility` port is not consulted. The search applies it in SQL (`playableOnly`)
before the window, so hidden players never use up the result, and the service filters the loaded
accounts again for an identity service that predates the flag.
The route accepts `limit` up to 100, but a typed search returns at most `PLAYER_SEARCH_MAX_LIMIT`
(50) players: the account reader's search cap. The exclusion set travels with the search
(`excludeUserIds`, filtered in SQL, at most `PLAYER_SEARCH_EXCLUDE_MAX` (500) ids; a viewer with more
exclusions has the rest filtered on the result only), so blocked players do not use up the window; the service
filters it again on the result, so an identity service that predates the field still never lists an
excluded player.

## Transfer check

The module binds `CHAT_TRANSFER_CHECK`, the one read an overlay's money transfer (gift, claim, rain,
donate) makes of chat state: the command row is enabled, the actor may post to the room, a context
room's send policy allows it, and which counterparts are in a block with the actor. It requires the
caller's transaction and reads everything through it, and takes a shared `chatBlockLockKey` lock per
direction, so a concurrent `blockUser` waits for the money to commit. Bans and membership take no
lock: a change committed while the money transaction runs is not seen. Mutes are not checked and a
counterpart's own bans are not read. `counterpartIds` is capped at `CHAT_TRANSFER_MAX_COUNTERPARTS`.
It moves no money; the overlay refuses on the verdict.

A service that does not load chat reaches the check over the internal API: the module serves it at
`POST /internal/v1/chat-commands/transfer-check` to the `SERVICE_NAME`s in
`CHAT_TRANSFER_CHECK_CALLERS` (unset refuses every caller), on a transaction of its own that ends
with the answer, and the `chat-remote` plugin binds the port there. That binding holds no block
lock, and an unanswered check refuses as `chat_unavailable`. The route always runs the local check:
never bind it to a remote one.

## Ports consumed

- `ACCOUNT_READER` - `searchPlayers`/`getAccounts` for `@mention` autocomplete and the viewer's role. A
  chat service on a database of its own gets the identity service's reader here, so the search never
  reads a platform table; it matches usernames, and a staff viewer also sees online staff whose name
  or username matches.
- `CHAT_BLOCK_READER` - `getExcludedUserIds(viewerId)` to filter blocked and ignored players out of
  mention search; `getBlockedUserIds(viewerId)` for blocks alone, so a probe outside chat never
  reveals an ignore; `getBlockerIds(userId)` for the users who block `userId`, in one read.
- `CHAT_TRANSFER_CHECK` refuses an enabled command whose stored limits no longer parse
  (`command_disabled`) instead of reading them as no limits.
- `CHAT_ROOM_ACCESS`, `CHAT_CONTEXT_SEND_POLICY` - room access and the context send policy, for
  `CHAT_TRANSFER_CHECK`.
- `AUDIT_WRITER` - `record(...)` for `adminUpdateCommand`'s `chat.command.updated` audit entry.

## Don't

- Don't add money movement, wallet access, limit enforcement or idempotency here. Player-to-player
  transfers are operator-specific and belong in an overlay extension, not in the public platform.
  This module stays a registry and a search endpoint.
- Don't widen `CommandConfigSchema` to carry operator-specific mechanics. It describes limits a
  command may be configured with, not how any command behaves.
