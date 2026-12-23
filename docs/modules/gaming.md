# Gaming

The game catalog, category ordering, and round management module. `docs/catalog.json` is the exhaustive list of this module's tables, routes and events. This file focuses on per-category game ordering - the most complex surface.

## What this module owns

- **The game catalog** - providers, categories, tags, games, and category membership.
- **Game rounds** - a player's engagement with a game; started by the player, concluded by the provider.
- **Category ordering** - every category has a configurable sort with a materialized, job-written effective order, manual drag-and-drop positioning, and pinned slots.
- **Rule-based category membership** - a category can be populated by a rule instead of by hand: a pipeline of clauses over an operator-extensible catalog of rule kinds (built-ins: providers, tags, most played); see below.
- **Player game favorites** - a player's hearted games, capped at 200; see below.
- **Game review** - a newly imported game waits in a review queue, off, until an admin approves it or its provider auto-approves; see below.
- **Its agent surface** - `gaming.top_games`, a read tool under `report:view`, ranks the games per currency by the completed rounds of a range, with the figures the admin game performance report shows, through `ADMIN_GAME_REPORTING.rankGamesPerCurrency` - so a rebound report ranks for the agent too; `gaming.top_providers`, under the same grant, ranks the providers per currency by their games' rounds, through `rankProvidersPerCurrency`, each by `providerId` with the games played. `games.find` and `games.categories`, under the `game-config:view` grant the admin catalog routes assert, list the catalog games (by name, provider, type, review status, whether switched on, category) and the categories, each by `gameId` or `gameCategoryId`. All are served only through the MCP kernel (ADR-0042).
- **Read ports** - `GAME_CATALOG_READER` for cross-module access (lobby sections, promotions) and `GAMING_COMMANDS` for wallet integration (`accumulateExternalRound`, `setGameAvailability`, `setGameAvailabilityInTransaction`) and catalogue imports (`notifyGamesCreated`, `notifyGamesChanged`).

## Game thumbnails

Every game carries both `thumbnailUrl` (synced from a catalogue provider or aggregator) and `customThumbnailUrl` (operator-set override). Set `customThumbnailUrl` on `PATCH /backoffice/gaming/games/{id}` to any https URL up to 512 characters once normalized; `null` clears it and omitting the field leaves it untouched. A catalogue sync writes only `thumbnailUrl` and never touches the custom field.

The value is stored and returned normalized (`new URL(v).href`), never the raw input, and a URL carrying credentials (`https://user:pass@host/...`) is rejected outright. Its host must be on `PlatformConfig.gaming.allowedThumbnailHosts` (exact host or subdomain match, same shape as `cms.allowedBannerImageHosts`) - empty by default, so every custom thumbnail is rejected until an operator lists at least one host. This matters because the value is rendered as an `<img src>` to anonymous players: an unlisted host would let an operator (or a compromised admin account) turn it into a tracking pixel against an arbitrary third party.

Both fields are exposed on every game output (admin and public game lists and detail, category games, rule preview, `GAME_CATALOG_READER` `CatalogGame`, lobby `GameSummary` and `FeaturedSlot`), and both are included in `gaming.game.updated` before/after snapshots; legacy events predate this field and carry `customThumbnailUrl: null`.

The consumer resolves precedence: `customThumbnailUrl ?? thumbnailUrl`. Core exposes both and leaves the choice to the consumer so a fallback path always exists.

## Game metadata in the public list

`metadata` holds whatever the catalogue feed sent for a game and can run to many kilobytes. `PlatformConfig.gaming.listMetadataKeys` names the top-level keys `GET /gaming/games` sends, with or without a search term; every other key stays out of the list, and metadata that is not a record is sent as `null`. An empty array sends no key at all.

Left unset, the list sends the whole record, so an upgrade never takes a field away from a client that reads it. Set it to the keys the client's game cards read. A client that treats a missing key as a permission (a game is playable in demo unless its metadata says otherwise) must have that key on the list.

The game page routes, the favorites list and the admin catalogue always send the whole record.

## Public catalogue reads: cache, paging and search limits

Every public catalogue read, the lobby's category games and search included, is cached for 30 seconds under one catalogue epoch. An admin change to the catalogue starts a new epoch, so a game or provider switched off leaves lists and searches at once.

A search term is trimmed, its inner whitespace collapsed and its case ignored, so the same words share one entry. Searches share 256 cache slots: a term that lands on a slot another term holds is answered from the database, so typing random terms cannot fill the cache.

`GET /gaming/games` with `q` and `GET /lobby/search` share one budget of 300 searches a minute per IP and answer 429 beyond it. Browsing without a term is not limited.

`GET /lobby/categories/{slug}` takes `page` and `limit` and returns `total` beside the games. Without them it returns the first 500, which is also the largest page.

## Per-category game ordering

A category's games are ordered by a configurable sort definition. The operator can choose from built-in sorts (`manual`, `name`) or overlay-supplied custom sorts (RTP, volatility, revenue, plays) without forking core. An active category can also have pinned games that hold fixed slots regardless of sort, and the operator can drag and drop to manually reorder any time.

### Sort definitions and the GAME_SORT_CATALOG seam

A sort definition is a `GameSortDefinition<Params>`:

- **`key`** - the stable sort identifier (e.g., `'manual'`, `'name'`, `'rtp'` in an overlay).
- **`directions`** - an ordered array of supported directions; the first is the default (e.g., `'asc'` only for manual, `'asc' | 'desc'` for name or stats).
- **`paramsSchema`** - a real Zod schema (not a duck-typed parser), so the admin route `/backoffice/gaming/sort-options` can emit its JSON Schema for a dynamic config UI.
- **`refreshIntervalMs`** (optional) - for a sort over data that changes without a catalogue event (round counts, revenue): the rank sweep marks a clean category with this sort dirty once its last successful rank is older than this, so its order follows the data. Must be 60 seconds (the sweep interval) to 365 days; `defineGameSort` and `createGameSortCatalog` reject anything else. Without it, a category re-ranks only when something about it changes.
- **`rank(input)`** - an async function returning an ordered list of game ids from any source: a SQL query, an external ranking service, a cached analytics rollup. The function receives:
  - **`categoryId`** - the category to order.
  - **`gameIds`** - every current member of the category (including inactive games).
  - **`direction`** - the operator's chosen sort direction.
  - **`params`** - parsed sort-specific parameters (e.g., `{}` for built-ins, `{ window: 7 }` for a 7-day revenue window in an overlay).

`defineGameSort()` validates and wraps a definition; `createGameSortCatalog()` assembles a map keyed by sort key. The gaming plugin binds `GAME_SORT_CATALOG` to a catalog of the two built-ins via `createDefaultGameSorts()`. The catalog is a non-sealed (replaceable) token: an overlay rebinds it to add custom definitions (e.g., an attribute or stats sort) alongside or instead of the built-ins, without touching this module.

A sort definition receives every category member, including games an operator marked inactive. A definition _may_ filter or re-order based on active state, name, metadata, external data, or anything else it can access - but it must return game ids only, never compute SQL order expressions or fixed enums. The seam stays definition-agnostic: core merges pins and materializes the result into the database; definitions only answer "what order would this category be in?".

### Built-in sorts

**`manual`** - the operator's own drag-and-drop order, stored on each category-game link. `rank()` reads `position` (nullable, per-member) from the database; games without a position sort last by name. This sort is write-only on the positions themselves (the reorder route, below) and read-only by the definition.

**`name`** - alphabetical by game name, both ascending and descending. This sort ignores `position` entirely; dragging a game does not change its alphabetical rank until the category switches back to manual or another operator-supplied sort.

Attribute and stats sorts (RTP, volatility, release date, revenue, plays, average bet) are supplied as `GameSortDefinition`s in an overlay plugin that rebinds the catalog. Round-count reporting is available through `ADMIN_GAME_REPORTING` and powers the `most_played` membership rule below; core does not yet ship a corresponding sort. Money-based sorts need an operator-defined currency policy.

### Configuration on a category: sort key, direction, and params

A category carries:

- **`sortKey`** - which sort definition to apply (e.g., `'manual'`, `'name'`, `'rtp'`). A category always has one; the default is `'manual'`.
- **`sortDirection`** - the chosen direction within that definition (e.g., `'asc'` or `'desc'` for name, `'asc'` only for manual). `null` means "the definition's default", its first declared direction. A PATCH that sends `sortDirection: null` resets to that default; omitting the field keeps the current direction, unless the key changed or the definition no longer offers it, in which case it also falls back to the default.
- **`sortParams`** - a JSON object of sort-specific settings (e.g., `{}` for built-ins, `{ window: 7 }` for a 7-day stats sort). Validated against the definition's `paramsSchema` when a sort-config change writes them.

The sort config is read-only on admin reads and changed via `PATCH /backoffice/gaming/categories/{id}` with `sortKey`, `sortDirection` and `sortParams`. A sort key unknown to the catalog, a direction the definition does not offer, or params its `paramsSchema` rejects are all rejected with a `GameSortConfigInvalidError`.

Concurrent admin writes to a category's sort config, order, or pins are last-write-wins, like every other admin PATCH in this module: there is no client-supplied version to detect a stale read. Each write path locks the category row `FOR UPDATE` inside its own transaction (`GameCategoryService.lockCategoryRow`), so two concurrent writes serialize rather than racing, and every write is recorded in the audit trail with a before/after snapshot - see [Audited events](#audited-events) below.

### Materialized ranks: a job-computed effective order

Core **never computes a category's order at request time**. A background job (`gaming.category.rank`, one per category, triggered by category changes) is the _only_ writer of the `rank` column on `game_category_game` - the materialized effective order.

- **`position`** (nullable, per-member) - the operator's own manual order, written only by the reorder route (PUT). Set only for games an admin dragged into their new position. `null` means "I was never explicitly positioned by an operator."
- **`rank`** (nullable, per-member) - the job-materialized effective order, written only by the rank job. A run assigns every member a 0-based sequence number within the category. `null` means "the job hasn't ranked me yet", which holds only until the category's first run.

Splitting the two means a category can switch from `name` to `manual` and back without losing the operator's manual order in between. The next rank run simply re-reads `position` under the `manual` sort and materializes a new sequence.

Every public and admin read orders by `rank` first (ascending), falling back to name and id for any game not yet ranked (the first run may not complete before a player loads the category). This ordering is defined once in `categoryGameOrder()` in the shared catalog helper, used identically by the public list route and the `GAME_CATALOG_READER` port.

The ranking service claims a category version before computing. Each configuration, order, pin, membership, name, or playability change increments that same version inside its transaction. Before writing ranks, the service locks the category and checks the claimed version. An invalidated result never touches the materialized order, even if the configuration changed away and back. A stale success or failure retries from current inputs, up to three attempts; continued contention leaves work for the periodic sweep. A claim only succeeds on a dirty category, so a queued job whose work another run already finished returns without computing.

Every relevant mutation also records durable dirty work. A claim bumps the same marker, so a run whose adapter fails leaves the category dirty and retryable. The marker uses the database wall clock at the write, rather than the transaction start time; a writer that began before an earlier successful run cannot make its newer work appear already processed.

The periodic sweep runs every minute. It first marks dirty every clean category whose sort declares `refreshIntervalMs` and whose ranks are older than that, keeping `updatedAt`, then enqueues at most 200 dirty categories, oldest first. Claims move attempted categories behind older pending work, preventing a failing category from monopolizing a full backlog. Unknown definitions, invalid parameters and adapter errors preserve both the previous ranks and the last successful evaluation time. They remain eligible for a later sweep, so fixing a temporary dependency failure or restoring an overlay does not require another configuration change. Each failure increments `rankFailures`, and the sweep skips the category until 2 minutes have passed since its last attempt, doubling per consecutive failure up to an hour; a success resets the count. A write that enqueues directly still runs at once.

A successful write records the exact database dirty timestamp as its success timestamp under the version lock. This preserves PostgreSQL timestamp precision: rounding through a JavaScript date would otherwise leave a successful category appearing dirty. Definition validation and option discovery live in the sort service; event selection and the sweep live in the trigger service. Plugin code only wires those services to events, jobs, and routes.

### Pinning a game to a fixed slot

`game_category_game.pinnedPosition` (nullable, 0-based, `CHECK (pinned_position >= 0)`) fixes a game's slot regardless of the category's current sort.

The merge happens in core, never inside a `GameSortDefinition`. `rank()` keeps exactly the contract it always had (an ordered list of member ids) and stays completely unaware pins exist. After sanitizing a definition's output to the category's actual members, `GameSortRankingService` merges pins via the pure `mergePinnedOrder` function:

1. Split the sanitized order into playable and unplayable members (`playableGameCondition` - the game and its provider are both active and the vendor has not marked the game unavailable).
2. Merge pins into the playable members only. Each pinned game claims its slot; a slot past the end of the playable list clamps to the last position. Several overflowing pins stack at the tail in ascending slot order relative to each other. A pin whose game isn't in the playable list this pass (omitted by the definition, or currently unplayable) is silently ignored.
3. Append the unplayable members after, in the definition's own order.

**Slots are relative to what a player can see** - a pin at slot 0 always means "first among visible games." A playability change (a game or its provider flips `isActive`, a game's vendor-availability flag flips) can move a pin's absolute position even though nothing about the pin itself changed, so every write that can flip playability marks affected categories dirty.

A definition never sees pins, so custom sorts get pinning for free. The merge is in exactly one place, so its correctness properties hold regardless of how many sort definitions exist. A pin composes with _any_ current or future sort with no cooperation required from that sort's author.

Max pins per category is 100 (`GAME_CATEGORY_PINS_MAX`).

### Reorder: dragging any game switches the category to manual sort

The reorder route (`PUT /backoffice/gaming/categories/{id}/games/order`) materializes a manual order from a list of game ids and automatically sets `sortKey: 'manual'`, `sortDirection: null`, `sortParams: {}` in the same transaction. This holds even when the category was already manual - the write is simply a no-op in that case. Rejecting with a field error if `'manual'` is not bound in the catalog gives the same "unknown sort key" failure mode the sort-config PATCH has.

The visible order is preserved across the switch. The dragged `gameIds` get positions `0..n-1`. Every member NOT listed keeps its current effective order (rank, name, id - the same fallback ordering every reader uses) seeded as positions `n, n+1, …` in one SQL statement - never `null`. A game the operator never touched does not visibly jump.

Input validates:

- **`gameIds`** - must be unique, 1 to 2000 items, and every id must be a member of the category. Non-members are rejected with `CategoryGameNotMemberError`; duplicates fail validation before the request reaches the handler.

Output returns:

- **`sortKey`, `sortDirection`, `sortParams`** - the new sort config (always `'manual'`, `null`, `{}`), so the caller's config view stays consistent without a follow-up GET.

The event `gaming.category.games_reordered` carries `before`/`after` as the _full_ pre- and post-drag effective order (every member, not only ones with a pre-existing manual position - a category's first-ever drag still audits a complete list, never `[]`), plus `sortKeyBefore`/`sortKeyAfter` and `sortDirectionBefore`/`sortDirectionAfter` and `sortParamsBefore`/`sortParamsAfter`, so the audit trail shows the mode switch and the direction/params it silently resets, not only the position change.

A pin is untouched by any of this: dragging a different game only ever changes that game's position, and the pin still wins the pinned game's slot on the very next rank run.

### Read paths: public and admin

**Public read** (`GET /gaming/games?categoryId=...`) - ordered by the category's materialized rank, with fallback to name. `position`, `rank`, and `pinnedPosition` never appear on public game schemas.

**Admin read** (`GET /backoffice/gaming/categories/{id}/games`) - paginated list of category members. Each game carries:

- **`position`** (nullable) - the operator-written manual position, `null` if never explicitly positioned.
- **`pinnedPosition`** (nullable) - the operator-written pin slot, `null` if not pinned.
- **`isPlayable`** - active game, active provider, not vendor-unavailable. Pins are placed among playable games only, so a pin on an unplayable game holds no slot until it becomes playable again; an admin UI should offer pinning only when this is `true`.

The list is returned in the same effective order players see (`categoryGameOrder()`), not in raw `position` order, so a drag-and-drop UI shows what it is about to reorder even while the category is on an automatic sort. A reorder or pin change is reflected here only once the rank job has run, so a client that re-reads immediately may still see the previous order.

**Cross-module read** (`GAME_CATALOG_READER.listPlayableGamesInCategory(categoryId, { limit })`) - called by lobby sections and promotions. Returns an ordered list of playable games (active game, active provider, not vendor-unavailable), capped at `limit`. Falls back to name ordering for any game not yet ranked.

The lobby module's own `lobby_category`/`lobby_category_game`/`featured_slot` system is unaffected and unaware of gaming sorts. A lobby section that surfaces a gaming category still reads it through `GAME_CATALOG_READER`, so it inherits the category's configured order automatically - but the lobby layout itself is cached (by default 30 seconds), so a re-rank triggered here can take up to that TTL to become visible in lobby sections.

## Player game favorites

`game_favorite` holds one row per `(userId, gameId)`; a player may hold at most `GAME_FAVORITE_LIMIT` (200). Every route acts on the session's own player.

- **`GET /gaming/favorites`** - full game cards, newest-favorited first. A game hidden by its own or its provider's inactive state, or by vendor unavailability, is omitted but keeps its row, so it reappears when the game is playable again.
- **`GET /gaming/favorites/ids`** - every favorited id, hidden games included, so a heart icon can render its state anywhere without loading the cards.
- **`POST /gaming/favorites`** - `{ gameId }`. Idempotent: re-favoriting a game already on the list succeeds even at the cap. `NOT_FOUND` for an unknown game or one not currently playable, `CONFLICT` past the cap; the count and insert run under a per-player advisory lock.
- **`DELETE /gaming/favorites/{gameId}`** - idempotent; removing a game that is not a favorite succeeds.

Deleting a game cascades to its favorite rows.

## Rule-based category membership

A category's `membershipMode` is `manual` (the default: an admin adds and removes games) or `rule` (`GameCategoryMembershipService` owns the category's `game_category_game` rows). A rule is **materialized** into the same link table a manual category uses, so every reader - the public list, `GAME_CATALOG_READER`, the lobby, sorting, pins - works unchanged and never evaluates a rule at request time.

Three services split the work, mirroring how sorts are laid out: `GameCategoryRuleService` runs rules against the catalog and never writes (resolve, save-time checks, preview, options); `GameCategoryMembershipService` writes what a rule resolves to (`evaluate`, and the job entry point); `GameCategoryMembershipTriggerService` decides when a category is re-evaluated (event matching, the debounce, the sweep, `notifyGamesCreated`).

### The rule: an ordered pipeline of clauses

`membershipRule` (`GameCategoryRuleSchema` in `@openora/core/contracts`) is a list of 1-10 clauses, `{ key, params }`. Each `key` names a **rule definition** in `GAME_CATEGORY_RULE_CATALOG`; `params` is that definition's own shape. The clauses run in order as a pipeline: the first matches over the whole catalogue, and every later clause only narrows what the one before it left. So clauses AND together, a ranking clause belongs last, and the same key may appear twice (two `tags` clauses require a tag from each).

For example, a rule that keeps games of chosen providers, then requires a chosen tag, then keeps the most played of what is left is three clauses in that order: `providers`, `tags`, `most_played`.

Built-in definitions (`createDefaultGameCategoryRules()`):

| Key           | Params                                | Matches                                                                                                |
| ------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `providers`   | `providerIds` (1-50)                  | a game of ANY listed provider                                                                          |
| `tags`        | `tagIds` (1-50)                       | a game carrying ANY listed tag                                                                         |
| `most_played` | `periodDays` (1-365), `limit` (1-500) | the `limit` most-played of the games it is given, by completed rounds in the window, most played first |

`providers` and `tags` match a game whether or not it is playable, exactly as a manual category can hold an inactive game; readers already hide unplayable games from players. `most_played` declares no `isAffectedBy`: it aggregates the round table, so it is refreshed by the sweep (which its rolling window needs anyway) and on demand, never by a burst of catalogue events. It ranks **playable games only**, so an inactive game never takes a slot a player would see as a gap. Ties break on game id, and a game with no completed round in the window never qualifies, so a quiet catalogue yields fewer than `limit` games rather than arbitrary ones.

`most_played` counts come from `ADMIN_GAME_REPORTING`, so an overlay that rebinds the report also drives it: its optional `rankGamesByRounds` when bound - core's counts completed rounds and applies the limit in one query - otherwise the full `listGamePerformance` aggregation, ranked by `roundsPlayed`. As a rule's first clause it calls the optional `rankAllGamesByRounds` instead, which ranks every game without listing the catalogue; only when unplayable games took some of the top `limit` slots does it list the playable games and rank those. A round count is currency-neutral, so there is nothing to convert on a multi-currency catalogue. A money-based ranking (revenue, volume) is deliberately not built in: it would sum amounts across currencies unconverted. An operator who wants one writes it as a definition in an overlay, where the currency policy is theirs to choose.

A rule may match at most `GAME_CATEGORY_RULE_MATCH_MAX` (5,000) games - checked after every clause, not only the last, so a ranking clause does not rescue a filter that is too broad.

### Rule definitions and the GAME_CATEGORY_RULE_CATALOG seam

The catalog mirrors `GAME_SORT_CATALOG`: a non-sealed token the gaming plugin binds to the three built-ins, which an overlay rebinds to add its own kinds (new releases, a game type, a metadata attribute such as RTP, an exclusion) alongside or instead of them. `defineGameCategoryRule()` takes:

- **`key`** - a slug in the same shape as a sort key.
- **`paramsSchema`** - a real Zod schema. Params are JSON (`z.json()`, since they live in a `jsonb` column and on audit events) and are parsed with it when a rule is saved; the parsed value is what is stored, so it must still be plain JSON and again before every run; `GET /backoffice/gaming/category-rule-options` publishes its JSON Schema for a rule-builder UI.
- **`resolve({ params, candidateIds, now })`** - returns matching game ids, best first, from any source it likes. `candidateIds` is `null` for a rule's first clause (query the catalogue rather than loading it) and otherwise the games left so far. The result is lowercased, de-duplicated, stripped of malformed ids and cut down to `candidateIds`, so a careless definition cannot widen the set or fail the link writes. A result that is not an array is an invalid rule, never an empty match.
- **`validate(params)`** (optional) - a problem only a lookup can find, as a message, or `null`; a throw is treated as a rule that cannot be saved. The built-ins use it to reject a provider or tag id that does not exist.
- **`isAffectedBy(params, change)`** (optional) - whether a catalogue change (`providerIds`, `tagIds`, `playabilityChanged`) could alter the match, for event-driven re-evaluation. A definition without it is refreshed by the sweep and on demand only.
- **`exposesReporting`** (optional) - set when the result reveals reporting data an admin with only `game-config:view` must not infer, such as a revenue ranking. Previewing it, sending it in a create or update (in either mode), switching a category that stores it to rule mode, re-evaluating it, or filtering the admin game search with it needs `report:view` on top of the route's own `game-config` permission. Once saved, the category's members are the ranking's result and are readable with `game-config:view`, like any category's. `category-rule-options` reports the flag so a rule builder can hide these kinds from an admin without `report:view`. The built-in `most_played` sets it: the caller picks its window and size, so a one-day window, or an earlier clause that leaves one game, shows whether a given game was played.

**A rule that does not resolve never empties a category.** Saving validates every key, the definition's parameters, their bounded JSON representation, and optional `validate` lookups before opening the configuration transaction. Unknown keys, invalid parameters, and failed reference validation reject the save with `400` (`GameCategoryRuleInvalidError`), including a switch to rule mode that reuses a stored rule. A `validate` that throws could not check the rule, so the save fails with `503` (`GameCategoryRuleUnavailableError`) and may be retried. Saving does not run the resolver during validation: it commits the configuration, then awaits one evaluation, which may retry stale computations. If resolution throws or exceeds the match cap, the save returns the persisted configuration with `membershipLastError` and preserves the previous members and last successful evaluation time. Preview and explicit evaluation reject an unresolvable or over-cap result with `400` (`GameCategoryRuleInvalidError`, `GameCategoryRuleTooBroadError`), and a `resolve` that throws - a timeout, an overlay's upstream down - with `503` (`GameCategoryRuleUnavailableError`).

A later background failure also preserves members and records its reason. An unresolvable rule waits for the hourly sweep rather than an immediate retry loop; a `resolve` that threw, or a run that lost every attempt to concurrent changes, fails its job so the queue retries it (3 attempts, exponential backoff from 5 seconds). A stored rule that no longer parses against `GameCategoryRuleSchema` (the column reads it as `null`) is an unresolvable rule, never a manual category, so changing that schema needs a backfill for existing rules. A category reports its state on three fields:

- **`membershipEvaluatedAt`** - when its games last matched the rule; written by successful evaluations only.
- **`membershipAttemptedAt`** - successful and failed evaluations, including a run that exhausts its retries while its category snapshot is still current. Stale attempts cannot replace newer status. The sweep orders by it (least recently attempted first), so a rule that never resolves goes to the back instead of holding a batch slot on every pass.
- **`membershipLastError`** - why the last evaluation failed (this module's own message, never a definition's raw error), cleared by the next success. Switching the category back to manual clears this and `membershipAttemptedAt`, keeping the stored rule.

Every clause's kind and parameters are checked before resolution begins. An empty match from an earlier clause cannot conceal a removed kind or invalid parameters in a later clause.

So a stuck rule shows an old `membershipEvaluatedAt` next to a recent `membershipAttemptedAt` and a reason, never as freshly evaluated.

### Mode switches and the manual-write guard

- **manual -> rule** needs a rule in the same PATCH, or one stored earlier. The category is evaluated before the PATCH returns; a successful evaluation **replaces** its hand-picked games with the rule's matches. A failed evaluation preserves them and returns the error in the category status.
- **rule -> manual** keeps the current games and the stored rule. The games become ordinary manual rows an admin can remove.
- **While a category is in rule mode** no manual write may add or remove its games: `PATCH /backoffice/gaming/games/{id}` whose `categoryIds` would add or drop a rule-mode category, and `POST /backoffice/gaming/games/bulk/categories` naming one, are rejected whole with `409 CONFLICT` (`GameCategoryRuleManagedError`). On the single-game `PATCH`, re-sending a rule-mode category the game is already in is not a change and is accepted; the bulk route has no such case and rejects any rule-mode category it names. Reordering and pinning stay available - they arrange members, they do not choose them. A pin on a game the rule later drops goes with the row.

`game_category_game.source` (`manual` | `rule`) records who wrote each row. Nothing reads it yet: it exists so a later "manual additions on top of a rule" feature can tell the two apart without a backfill that could not recover the answer. Today a rule-mode category holds only `rule` rows (the first evaluation converts or removes whatever was there), and a switch back to manual relabels them `manual`.

### When a rule is re-evaluated

Evaluation is a diff inside one transaction - insert the new matches, delete the stale rows, leave the rest (and their `position`/`pinnedPosition`) untouched - followed by a rank run when anything moved. It is idempotent, so every trigger below is safe to repeat.

| Trigger                                                                                                                   | Re-evaluates                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| category created in, switched to, or re-ruled in rule mode                                                                | that category, synchronously                                                                    |
| `POST /backoffice/gaming/categories/{id}/membership/evaluate`                                                             | that category, synchronously                                                                    |
| `gaming.game.updated` (provider, tags or `isActive` changed)                                                              | rules naming a moved provider/tag; a provider or `isActive` change is also a playability change |
| `gaming.games.bulk_updated` `add_tags`                                                                                    | rules naming an added tag                                                                       |
| `gaming.tag.deleted`                                                                                                      | rules naming the tag                                                                            |
| `gaming.games.bulk_updated` `set_active`, `gaming.provider.updated` (`isActive` flip), `gaming.game.availability_changed` | no built-in; an overlay kind whose `isAffectedBy` reads `playabilityChanged`                    |
| `gaming.games.created`                                                                                                    | rules naming the new games' providers/tags                                                      |
| `gaming.games.changed`                                                                                                    | rules naming the changed games' current or previous providers/tags                              |
| the `gaming.category.membership-sweep` schedule (hourly, `MEMBERSHIP_SWEEP_CRON`)                                         | every rule-mode category                                                                        |

Which rules a change reaches is each clause's own `isAffectedBy`; the right-hand column describes the built-ins. `gaming.tag.created`/`updated` and `gaming.provider.created` cannot change any built-in's match set and are not subscribed. Event-driven runs go through the `gaming.category.membership` queue, one job per affected category; changes arriving within `MEMBERSHIP_EVENT_DEBOUNCE_MS` are merged per process and looked up once, so a sync flipping a thousand games costs one category scan and one job per affected category. The sweep takes at most `MEMBERSHIP_SWEEP_BATCH_LIMIT` categories per pass, least recently attempted first.

**Core has no game-insert path.** Games arrive from whatever imports the catalogue - an aggregator sync overlay, a seed - writing `game` rows directly. Such an importer should call `GAMING_COMMANDS.notifyGamesCreated?.({ gameIds })` after it commits; that emits `gaming.games.created` (in batches of 1,000 ids). The method is optional on the port type so an overlay that already rebinds `GAMING_COMMANDS` keeps compiling; core's binding always provides it. An importer that rewrites existing rows (name, provider, tags) calls `GAMING_COMMANDS.notifyGamesChanged?.({ gameIds, tagIds, providerIds })` the same way, passing the tags and providers the games were linked to before so a rule naming one they left drops them. It marks every category holding those games rank-dirty, as an admin update does, and emits `gaming.games.changed` in batches of 1,000, which both re-ranks those categories and re-evaluates the rules it reaches. Pass only games that really changed: each one re-ranks every category it is in. An importer that calls neither is still covered by the membership sweep, but no sweep re-ranks a category for a rename it was never told about. An importer that flips a game's vendor-unavailable flag calls `GAMING_COMMANDS.setGameAvailability({ gameId, isUnavailable })`, or `setGameAvailabilityInTransaction(tx, args)` when the flip must commit with its own writes, such as an audit row through `AUDIT_WRITER.recordInTransaction`. Unlike the notify methods, an absent `setGameAvailabilityInTransaction` must fail the caller, not be skipped with `?.`, or the caller commits a record of a flip that never happened. It holds the game row until the caller commits, so flip one game per transaction and keep that transaction short. The transactional form never emits; on `changed: true` the caller emits `gaming.game.availability_changed` with the returned `event` after its transaction commits; the event queues the re-rank and rule re-evaluation and is the core audit record of the flip. The membership sweep is also the only trigger a `most_played` clause has as its rolling window moves and as new rounds complete (round completion deliberately does not trigger an evaluation - it is the hot money path).

### Lock order

Each membership evaluation atomically increments and claims `membershipSeq` before resolving its rule. It may write membership or failure status only while that sequence and the rule configuration remain current under the category lock. A newer evaluation, a membership configuration change (including a change away and back), or an affected catalogue event invalidates the claim. Stale successes and failures are discarded and re-evaluated from current data, at most three times. Ranking and unrelated category updates do not invalidate membership claims. This uses the same claim, compute, locked version check, and retry protocol as `rankSeq`, with independent counters for independent operations.

Every writer of `game_category_game` takes locks in the order **game rows, then the `game_category` row, then the link rows**. `updateGame` holds its game `FOR UPDATE` and then takes `FOR KEY SHARE` on the categories it touches; the bulk add does the same over its scope. The evaluator's link inserts would lock game rows (the foreign-key check) _after_ the category, so it instead reads the rule and the current members unlocked, locks the games it is about to insert `FOR KEY SHARE`, then locks the category `FOR UPDATE` and re-computes the diff; if the locked state disagrees with the unlocked read (rule edited, mode switched, another match appeared) it restarts, at most three times. The category `FOR UPDATE` conflicts with the `FOR KEY SHARE` the manual writers take, which is what makes the rule-mode guard race-free against a concurrent mode switch. For the same reason a mode switch evaluates _after_ its config transaction commits, not inside it, and a PATCH checks its rule (`normalizeRule`: definition code, on its own pooled connections) _before_ opening that transaction. Under the row lock it only confirms that the rule it checked is still the one in play, and restarts when a concurrent PATCH changed it - at most three times, then `409` (`GameCategoryUpdateContendedError`).

## Game review

Every game carries `reviewStatus`: `pending`, `auto_approved`, `approved` or `declined`, plus `reviewedAt`. A database check keeps a game off unless it is `approved` or `auto_approved`, because the lobby reads `is_active` alone: a game nobody approved can never go live, whatever path writes it. Games that existed before the review queue were backfilled to `approved`; a new row defaults to `pending`, so an importer or seed that inserts a live game must set its status.

**Importing.** An importer sets a new game's columns from `initialGameReviewState(provider.autoApproveNewGames, now)` (`@openora/core/contracts`): live and `auto_approved` when the provider has `autoApproveNewGames` on, otherwise off and `pending`. After it commits it calls `notifyGamesCreated`. Only the importer knows when an `auto_approved` game goes live (at insert, or later if it holds the game off until its own setup is written), so it emits `gaming.games.auto_approved` (`{ providerId, gameIds }`, at most 1,000 ids) once at that point; that event is the game's audit record. A game the aggregator later retires keeps its review status; `isUnavailable` already hides it, and it drops out of the pending counts.

**Reviewing.** Both routes need `game-config:update` and move `pending` games only:

| Method | Path                                   | Purpose                                                                                                                                                                                     |
| ------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/backoffice/gaming/games/{id}/review` | `{ decision: 'approve' \| 'decline' }` on one game. 404 for an unknown id, 409 when the game is not `pending`.                                                                              |
| POST   | `/backoffice/gaming/games/bulk/review` | The same decision over `gameIds` and/or `providerIds`, capped at 5,000 matched games. A provider matches its available pending games; a named game in any other status counts as unchanged. |

Approve sets the game live the same way an enable does: it re-ranks the game's categories, emits `gaming.games.bulk_updated` (`set_active`), and reports `unplayableGameIds` for a game whose provider is off. Decline leaves the game off.

**Enabling.** Enabling a game by id - the game PATCH with `isActive: true`, or `setGamesActive` naming it in `gameIds` - is the admin's decision on that game, so it approves a `pending` or `declined` game too. A provider-scope enable does not: it leaves `pending` and `declined` games off and returns how many it skipped in `reviewSkippedCount`. Disabling never touches review status.

**Reading.** The admin game list filters on `reviewStatuses` and returns `reviewStatus`, `reviewedAt` and `createdAt`. A provider's admin detail carries `autoApproveNewGames` (set through the provider PATCH) and `pendingReviewCount`; the catalog stats carry `games.pendingReview` and `providers.autoApprove`. Pending counts leave out unavailable games.

**Events.** `gaming.games.reviewed` carries the admin's `actorId`, `decision`, `previousStatus` (`pending` or `declined`; one event per status) and `gameIds`. Every review-route and `setGamesActive` event carries a `bulkOperationId`, shared with the `bulk_updated` event when the write enabled games; a PATCH approval carries none. `gaming.games.auto_approved` is audited as a system action on the provider. Provider events carry `autoApproveNewGames`, defaulting to `false` when replaying an older event.

## Admin routes

| Method | Path                                                     | Purpose                                                                          |
| ------ | -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| GET    | `/backoffice/gaming/categories`                          | List all categories (active, inactive, with counts)                              |
| GET    | `/backoffice/gaming/categories/{id}`                     | Read a category's full config (sort key, direction, params)                      |
| POST   | `/backoffice/gaming/categories`                          | Create a category (slug, name, translations, sort config defaults to `'manual'`) |
| PATCH  | `/backoffice/gaming/categories/{id}`                     | Update a category's config, including sort key/direction/params                  |
| GET    | `/backoffice/gaming/categories/{id}/games`               | Paginated list of category members with `position` and `pinnedPosition`          |
| PUT    | `/backoffice/gaming/categories/{id}/games/order`         | Reorder games (switches to `'manual'` sort)                                      |
| PUT    | `/backoffice/gaming/categories/{id}/games/pins`          | Update pinned slots (replace-all write)                                          |
| GET    | `/backoffice/gaming/sort-options`                        | List available sort definitions with their JSON Schemas for a config UI          |
| GET    | `/backoffice/gaming/category-rule-options`               | List the bound rule kinds with their params JSON Schemas for a rule-builder UI   |
| POST   | `/backoffice/gaming/categories/rule-preview`             | Match count and first page for an unsaved rule; writes nothing                   |
| POST   | `/backoffice/gaming/categories/{id}/membership/evaluate` | Re-evaluate a rule-mode category now                                             |

`POST`/`PATCH` on a category also accept `membershipMode` and `membershipRule`. The preview needs `game-config:view`. The preview, a create or update that sends a rule or switches to rule mode, and an on-demand evaluation also need `report:view` when a clause's definition sets `exposesReporting`, as the built-in `most_played` does. The check runs on the rule the write stores and the evaluation resolves, re-checked on every retry, so a rule another admin saves meanwhile is never applied on the strength of a check against the one before it.

## Admin game list geo filters

`GET /backoffice/gaming/games` takes three geo filters. Any of them needs `compliance:view` on top of `game-config:view`, and answers 400 when the compliance module is not loaded. A game counts as blocked in a country when it or its provider has a rule for that country, as in `ComplianceService.checkGame`.

- **`geoBlocked`** - `true`: blocked in at least one country. `false`: no game or provider rule at all.
- **`geoBlockedCountries`** (up to 50) - blocked in every listed country. Not combinable with `geoBlocked=false`.
- **`geoAvailableCountries`** (up to 50) - no game or provider rule for any listed country. Not combinable with `geoBlocked=true`, and must not share a code with `geoBlockedCountries`. If a listed country is blocked platform-wide, the page is empty; `GET /compliance/blocked-countries` tells the caller why.

## Admin game search rule filters

`POST /backoffice/gaming/games/search` takes every `GET /backoffice/gaming/games` filter as a JSON body, plus `rules`: up to `ADMIN_GAME_RULE_CLAUSES_MAX` (5, fewer than a category's 10) clauses of the same `{ key, params }` shape a rule-mode category stores, so any kind bound in `GAME_CATEGORY_RULE_CATALOG` (an overlay's RTP range, say) also filters the admin list. It is a POST because a query string carries a clause's numbers and booleans as strings and drops its empty arrays.

- The clauses run as the same pipeline a category rule does, then narrow the list alongside the other filters. Order follows the list's own sort, not the last clause's.
- A clause whose definition sets `exposesReporting`, the built-in `most_played` included, also needs `report:view`, as on the category routes.
- The rule may match at most `ADMIN_GAME_RULE_MATCH_MAX` (20,000) games, checked after every clause and before the other filters narrow anything, so the narrowest clause belongs first. Above it the route answers 400 with `GameSearchRuleTooBroadError`, whose `data` is `{ reason: 'rule_filter_too_broad', matchedCount, max }`. An unknown key or unparsable params is 400, and a definition that throws is 503, as on the rule preview.

## Round ledger and `ledger_game`

Round code (`startRound`, `GAMING_COMMANDS.accumulateExternalRound`) resolves a game through `ledger_game`, never the catalogue `game` table, and `game_round.game_id` carries no foreign key to `game`. Only a stake that opens a round checks it: such a stake on a game `ledger_game` lacks is refused with `GamingUnknownGameError` (contracts; `404` on the start route) before any round row or money moves, and a provider bridge answers that stake with a final, non-retry "unknown game" code. A call with no stake (win, refund, rollback, final) is never refused, even as a round's first call (a free-round result, a settle that arrives before its bet), and neither is a stake on a round that already exists, because the provider has already moved that money.

`ledger_game` holds `provider_id`, `game_type`, the wager inputs `wager_product` and `rtp` (a fraction in [0, 1]; both nullable, written by whatever imports the catalogue), and a `version`. It is fed only by `gaming.ledger_game.projected`, a batch of game snapshots written to the outbox in the transaction that read them: `updateGame` emits one when the provider or game type moved, and `notifyGamesCreated` / `notifyGamesChanged` emit one for every game they report. `game.ledger_version` is drawn from the `game_ledger_version_seq` sequence by a trigger on every insert and whenever `provider_id`, `game_type`, `wager_product` or `rtp` changes, from any writer, and cannot be set by hand, so a game deleted and re-inserted under the same id still gets a newer version. The projection keeps the highest version it has seen, so a redelivered or reordered event is a no-op. Rows are never deleted, so reporting keeps the rounds of a game the catalogue dropped.

A round on a game neither table knows (a no-stake first call is never refused) still counts: the admin game performance report lists it under its id with game type `unclassified`, and the products report types a round by `ledger_game`, then the catalogue, then `unclassified`.

The latest completed rounds with a stake are read through `game_round_settled_at_id_idx`: filter on `status = 'completed'` and `bet_amount > 0`, order by `coalesce(ended_at, started_at)` and then `id`, both descending with the default null order, and limit. Another null order, or a filter that leaves out either condition, falls back to a sort of every match. The index is built without `CONCURRENTLY`, so the migration blocks round writes for one scan of `game_round`.

A round snapshots its wager inputs when it is created: `game_round.wager_product` and `rtp` are set once, from `ledger_game`, else from the caller's `wager` where the catalogue has none, and a trigger refuses any later change. A caller value that differs from the catalogue's is logged and dropped. The round row has no rtp CHECK: `accumulateExternalRound` refuses a caller rtp outside [0, 1] with `GamingInvalidRtpError` before writing anything, whichever value would have won, and the `game` CHECK holds the catalogue's. An `externalRoundId` belongs to one user, game and currency: a call naming it with any other is refused `GamingRoundOwnerMismatchError` and writes nothing. A catalogue edit therefore reaches new rounds only, never an open one. `startRound` always records `casino` and the game's rtp. A round created by a call with no stake still gets the snapshot, so a later stake on it never re-reads the catalogue.

An importer that writes `game` rows must call `notifyGamesCreated` or `notifyGamesChanged` after its commit. Until it does, those games fail closed: a stake on them is refused. The gaming module also runs `reconcileLedgerGames` (`backfillLedgerGames` under an advisory lock, writing only games the projection lacks or holds older) at every boot, logged with the number of rows it projected; a failed boot run is logged and retried, 1s doubling to 60s, until it lands. The same run is scheduled every 60s on the `gaming.ledger-game.reconcile` queue, so a game an old process imports during a rolling deploy, or one whose notify was lost, is projected within a minute without a restart. `backfillLedgerGames` (`@openora/core/casino/seed/gaming`) stays exported for a seed or import that wants it projected at once.

## Audited events

Every admin change to sort config, order, or pins emits an event carrying the actor's id, the before/after state, and optional request-origin metadata.

Every event below, and the other admin catalogue writes (`gaming.tag.*`, `gaming.provider.*`, `gaming.game.updated`, `gaming.games.bulk_updated`, `gaming.games.reviewed`, `gaming.category.created`) and the membership evaluation events, is written to the outbox in the transaction that made the change, so the audit record commits with it and is never lost to a crash after commit. A rolled-back change leaves no event, and the audit record is keyed by the event id, so a redelivery writes it once. Three paths are not atomic with their change: `setGameAvailabilityInTransaction` never emits, so its caller writes `gaming.game.availability_changed` on its own transaction with `emitInTransaction`; `notifyGamesCreated` and `notifyGamesChanged` run after the importer has committed, so they make `gaming.games.created`, `gaming.games.changed` and the ledger projection durable from that point, not atomic with the import.

- **`gaming.category.updated`** - `sortKey`, `sortDirection`, `sortParams`, etc. changed. Carries before/after snapshots of the full category config.
- **`gaming.category.games_reordered`** - Manual reorder via the PUT route. Carries `before`/`after` as the full ordered game-id lists (every member, not only previously-positioned ones), `sortKeyBefore`/`sortKeyAfter` to show the mode switch, and `sortDirectionBefore`/`sortDirectionAfter` plus `sortParamsBefore`/`sortParamsAfter` to show the direction/params reset a reorder always performs.
- **`gaming.category.pins_updated`** - Pins replaced via the PUT route. Carries `before`/`after` as ordered lists of `{ gameId, position }` objects.

- **`gaming.category.membership_evaluated`** - one evaluation of a rule-mode category that changed its games, or that an admin asked for. Carries `trigger` (`admin` | `event` | `schedule`), `matchedCount`, `addedGameIds`, `removedGameIds` and `relabeledCount` (rows kept but handed from `manual` to `rule` ownership). `actorId` is the admin for an on-demand or mode-switch run and the system actor (the zero UUID) otherwise; a scheduled or event-driven run that adds, removes and relabels nothing emits nothing. A mode or rule change itself is on `gaming.category.updated`, whose snapshots now carry `membershipMode` and `membershipRule` (defaulting to `manual`/`null` when replaying an older event).
- **`gaming.category.membership_evaluation.failed`** - an evaluation an admin asked for (on demand, or after a create or update) that failed and changed no games, audited as a failure. Carries `categoryId`, the admin's `actorId` and `reason` - the same module-owned message stored in `membershipLastError`, never a definition's raw error. A failed scheduled or event-driven run updates only the category status, since the sweep retries it; a run refused for a missing `report:view` is audited by the guard's denial event instead.

An event recorded before this feature carries no sort fields at all. The schemas default `sortKey` to `'manual'`, `sortDirection` to `null` and `sortParams` to `{}` on parse, so replaying an older event still parses and reports what those categories actually were.

## Design notes

**Why definitions return ordered ids rather than SQL order expressions or a fixed enum:**
Definitions live outside core, in overlays or the operator's own repo. Returning ids lets them pull from any source - a SQL query scoped to gaming tables, a call to an analytics service, a cached rollup - without exposing core's schema or query builder. The enum approach would require a core change and migration for every new sort an operator invents.

**Why order is never computed at request time:**
A request-time resolver would pull an external call and a full-category sort onto the hot public list-games path. Materializing ranks into the database decouples the public read from a sort definition's complexity and latency: the public read is one indexed join, whatever the sort does. The cost is staleness. A change normally re-ranks within the second, because the write also enqueues the job directly; the sweep interval only bounds how long a lost enqueue can go unnoticed, and the lobby layout cache adds its own TTL on top for lobby sections.

**Why `position` and `rank` are separate:**
A category can switch from `name` to `manual` and back. `position` (operator-written, manual only) and `rank` (job-materialized, any sort) being separate columns means the operator's manual order persists across sorts. Merging them would require either losing the manual order on a sort switch or storing the same data twice (one for each sort the category uses), complicating the model.

**Why the operator gets no version guard, but the rank job gets one:**
Every other admin PATCH in this platform is last-write-wins, and sort configuration, reorder, and pins follow that convention: concurrent writes serialize on the category row lock and both writes land in the audit trail, but neither caller must prove it read the latest state first. The internal version guard serves a different purpose: it prevents background work from applying an order computed before another run or an input mutation. An invalidated attempt must recompute before it can write.
