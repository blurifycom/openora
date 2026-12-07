# Support-Chat Adapter

The seam to a vendor that runs the player's live-support chat widget. Core decides which vendor
customer a player is and what support staff see about them; the vendor's HTTP calls, field
definitions and widget stay in the adapter. Core never learns a vendor's name.

Contract: [`packages/core/src/contracts/adapters/support-chat.ts`](../../packages/core/src/contracts/adapters/support-chat.ts).
Read it for the exact method names and shapes. This file covers what the port is for and how a
binding has to behave.

## What core sends, and what it never sends

The backend, not the browser, tells the vendor who the chat customer is, so a player cannot pose
as another player to support staff, and one player is one vendor customer on every device. The
session route takes no input: it always answers for the caller's own player.

Next to the chat, support staff see a context core writes server-to-server, so the player cannot
edit it: the player and user ids, username and email, the account status, whether a
self-exclusion or a cooling-off is in force, the KYC status, the rank name, the active wallet
currency and the full name of the player's account manager (null when they have none), plus when
it was read. The account status shows an active self-exclusion as
self-excluded, except that a suspended or closed account keeps its own status; the self-exclusion
flag is set whenever one is active either way. Responsible gambling is read the way compliance
reads it: a self-exclusion binds until it is lifted, even past its end date; a cooling-off ends at
its expiry, even before the sweep marks it expired.

Core never sends a balance, a document, a phone number or a date of birth. The context schema is
strict, so a field reaches the vendor only when it is added to the contract on purpose.

## What a binding must guarantee

- **One vendor customer per customer id.** Asked for a token without a customer id, create a new
  customer and answer its id. Asked with one, answer a token for exactly that customer. Never
  answer with another customer: core refuses such a token as unavailable rather than open a chat
  as someone else.
- **Answer the token in the port's shape.** Core validates it; a missing access token, a
  non-positive lifetime or anything else malformed answers the player as unavailable.
- **Throw the port's provider error with a listed reason code** on a refusal, an unreachable
  vendor or an unexpected answer. The codes are the six in `SUPPORT_HISTORY_FAILURE_REASONS`
  (`unauthorized`, `rate_limited`, `timeout`, `unavailable`, `not_found`, `bad_response`), as
  [Support history](#support-history) describes them, never free text. The code goes to the log,
  and for a failed sync to the job queue and the error reporter, and nowhere else; the player
  gets a fixed service-unavailable refusal with the reason `unavailable`. A JavaScript adapter can still pass any text; core logs it
  as `unlisted reason`. Any other error that escapes the adapter, or a provider error whose
  `reason` throws when read, is logged as `unexpected adapter error`, nothing of it kept, not
  even its name. The provider error may carry the original error as `cause`; core never reads,
  logs, reports or rethrows it.
- **Make the context sync idempotent.** The same context may be written more than once, and two
  syncs for one player may run at once. Core re-reads the context after each write and writes
  again when it moved, so the last write converges on the database's latest state; the adapter
  only has to write what it is given.
- **Own the vendor mapping.** Which vendor fields hold the context, their types and definitions,
  and the customer's display name and email are the adapter's. Mask the email in any log line.
- **Keep operator-owned fields in the adapter.** A field only one operator has, such as its own VIP
  flag or a back-office profile link, is added by that operator's adapter, not by core.

## Flow

1. The player opens the chat. Core throttles the call per player, because every call spends the
   operator's vendor quota.
2. A player already linked gets a token for their customer. A player opening the chat for the
   first time gets a new vendor customer, linked to them in the same transaction as its audit
   entry. When two first opens race, the first link wins and every caller gets its customer; the
   loser's vendor customer is left unused. A vendor customer already linked to another player
   fails the open instead of merging two players.
3. Core enqueues a context sync and answers the token at once; vendor writes never sit on the
   request path. On a first open the sync rides on an event committed with the link, so a job
   queue outage delays the first context instead of losing it.
4. The sync job writes the context for a linked player. It retries with backoff for about four
   hours, then logs an error and tries once at the top of each hour until a sync lands, so an
   outage does not leave support staff on a stale RG state. Each give-up reaches the bound
   error tracker with the player's user id and the last error. Every give-up for a player in the
   same hour shares one hourly try. Scheduling that try is itself retried once; when the job
   queue refuses it twice, or the process stops before it is scheduled, an error names the
   player and their context waits for their next refresh.
5. Besides every chat open, a linked player's context is refreshed when a self-exclusion starts
   or is lifted, when a cooling-off starts, ends or is lifted, when the account status changes or
   the account is closed or reopened, when the KYC status or rank changes, when the email
   changes, and when the account manager is assigned, changed or removed. The manager's name is
   read when player-management is loaded and stays null otherwise; a rename of the manager has no
   event, so it reaches the vendor on the player's next refresh. A player who never opened the
   chat gets no sync. A username change has no event today, so it reaches the vendor on the
   player's next chat open; the same holds for an active-currency change.

## Offline tickets

A player who does not want a live chat can write a ticket through the tickets route instead. The
body carries a subject, trimmed, between 1 and 150 characters, and a message, trimmed, between 1
and 5000 characters; both are required and any other field is refused, so a player cannot file a
ticket under someone else's name or address. The contract exports both limits as
`SUPPORT_TICKET_SUBJECT_MAX` and `SUPPORT_TICKET_MESSAGE_MAX`. Core hands the adapter the
requester's name (the account username) and email and the account language, all read from the
account on every request, plus the subject and the message.

- **The email must be verified.** A unique email is not a proven one: an account can be registered
  on an address its owner has not registered yet, and the vendor files the ticket under whoever owns
  that address. A player with an unverified email gets a forbidden refusal with the reason
  `email_not_verified`, and the adapter is not called.
- **One ticket per call, as given.** The adapter creates exactly one ticket authored by the
  customer, with the requester core sent and in no group; routing is the vendor's. It answers the
  vendor's own id for that ticket: 1-200 ASCII letters, digits and `_ . : # / = + ~ -` only. That
  shape is a sanity check against obvious mistakes such as an email address (`@`) or text with
  spaces, not a guarantee the value holds no personal data: a username or an encoded email still
  passes, so the adapter must answer the vendor's id field, never another one. Core validates the answer: one off
  that shape is logged as malformed, never itself, and the ticket is audited without an id; the
  player still gets success, since the ticket exists and a retry would file it twice. Mask the
  email in any log line, and throw the port's provider error with a listed reason on failure. The
  player then gets the generic unavailable refusal; the reason goes to the log only, and none of
  the email, the subject or the message reaches the response, a log line or the error reporter.
- **The subject and the message are untrusted text.** Core trims their ends and passes the rest
  untouched, HTML and control characters included. Send both to the vendor as plain text, never
  as HTML.
- **No dedupe.** The call is not idempotent and core never retries it, so a double submit files two
  tickets. Each player may file 5 tickets in 10 minutes; a body refused as invalid spends none.
- **Audited without content.** Each created ticket leaves one `support_chat.ticket.created` audit
  row naming the player and carrying the vendor's ticket id, so staff can match the row to the
  ticket; it holds none of the email, the subject or the message, and the player never sees the
  id. A failed
  audit write after the vendor created the ticket is logged as an error with the error's name and
  code and the player id, and the player still gets success.
- **Optional on the port.** A provider without the ticket method answers the tickets route
  service-unavailable with the reason `not_configured`, and boot logs one warning; the session route works as before.

## Unbound

Core binds no provider and no history reader. Without a provider, the session and tickets routes
answer service-unavailable with the reason `not_configured` and boot logs one warning; without a reader, the history
route does the same with its own warning. Whether a player is linked is read from the database, not
from the process, so a refresh still enqueues a sync for a player another process linked. A
process without a provider fails that job, logging a warning per attempt, and the queue retries
it, so in a fleet where only some processes have the provider bound the sync lands on one that
has it instead of being dropped. A give-up still schedules the hourly try, whichever process
gives up. With no provider anywhere and no linked player, nothing is enqueued and nothing fails.

To turn the support chat off, remove the module from `extensions.config.ts`, together with any
plugin that depends on it. Keeping the module loaded with no provider bound while players are
still linked is treated as a misconfiguration: each refreshed player keeps getting one try an
hour, and every failed one logs an error, until a provider is bound or the module is removed.

## Support history

A second port, `SUPPORT_HISTORY_READER`
([`packages/core/src/contracts/adapters/support-history.ts`](../../packages/core/src/contracts/adapters/support-history.ts)),
lets the back office list a player's vendor tickets and chat threads through the player-history
route (the catalog and the contract name it). It is a separate token from the chat provider: an
operator may bind either without the other. Only an admin holding the support-chat view
permission reaches it. No predefined role carries that grant except the super admin; an operator
gives it through a role it assigns, which needs the iam module loaded. Without iam, the static
fallback roles decide, and none of them grants it.

Core works out which identities belong to the player and hands them to the reader:

- **Tickets** are matched by the requester's email, inside email windows. Each window is one
  email the player held, from when it became theirs (registration or an email change) to when it
  stopped being theirs; the current email's window is open-ended. Previous emails come from the
  audit log's email-change rows, and only the three most recent are kept. A freed address can be
  registered by another player, so a ticket counts only when it was created inside its email's
  window: the reader must filter by creation date, never return every ticket an address ever
  opened.
- **The email trail is trusted from its end back to its first break.** An email change writes its
  audit row in the same transaction as the change, so a change can no longer be saved without its
  row. Rows written before that were appended shortly after each change, outside its transaction,
  so one of those can be lost, duplicated, land out of order or carry a skewed time. Each row
  carries the time stamped right after the change, so a slow write does not move a window's bounds;
  a row written before that field existed is timed by when it was written. A redelivered event
  written before that change appends its row again: a row that repeats any earlier one, change time
  included, counts once, but a repeated row without a change time cannot be told from a real repeat
  and breaks the trail. Core walks back from the current email: the last change must
  name the current email as its new one, each change must name as its new email the one the next
  change replaced, and each change's time must be later than every earlier change and registration,
  and no more than 5 seconds later than its own audit row was written (a change always comes before
  its write; the margin allows for clocks that disagree). At the first break walking back it stops:
  the windows after the break are kept, everything from the break back is dropped, the window opened
  by a change with a wrong time included, and a warning naming the user goes to the log. When even
  the last change cannot be trusted, there is no window at all: the tickets section reports a gap
  in the email trail and the reader is not asked. The rows are append-only and nothing repairs
  them; the player's next email change heals that state, unless an earlier row claims a time ahead
  of the real clock: every later change then reads as falling back, and the section keeps reporting
  a gap in the email trail until real time passes that stamp, which with realistic clock skew takes
  seconds. Core fails closed rather than trust it.
- **The email registered with anchors the oldest window.** Each account keeps the email it was
  created with, set once at registration. Accounts created before that was recorded have none.
  When the walk back ends without a break on a different email, compared case-insensitively, a
  first change was lost: the trail counts as broken and has no registration window.
- **Another account's changes bound the oldest window.** On every account, recorded registration
  email or not, a lost first change would otherwise leave the next email taken as held from
  registration, over the time another account held it; on accounts with a recorded registration
  email this check backs up the one above. When the trail is intact and its oldest
  window starts at registration, core looks for another account's email change naming that
  address, compared case-insensitively, after registration and before the window closes. The
  latest one decides: another account leaving the address opens the window then, and another
  account taking it drops the window, since nothing places when that account let it go. Either
  way the trail counts as broken: the tickets section is not complete, the warning goes to the
  log, and when no window is left the section reports a gap in the email trail.
- **What the trail cannot notice.** The lost rows below can only be rows written before email
  changes committed with their audit row, which is to say from before that deploy. On an account
  without a recorded registration email, a lost first change stays unseen when the other account's
  change of that address was lost too, or the address was freed another way, such as the account
  being deleted. A lost run of changes
  returning to the address it left (A to B recorded, B to C and C to B lost, B to D recorded) also
  leaves a trail that looks consistent, so B's window spans the gap. A change time later than the
  real change by no more than its audit write's own delay plus the 5-second margin also goes
  unseen: a fast clock with a delayed or redelivered write, or a legacy row timed by its write. It
  widens the earlier email's window by that much. A clock running behind goes unseen for as long as
  each time it stamps is still later than every earlier one, shifting the bounds by the lag.
- **Chats** are matched by the vendor customer the player is linked to. A player who never
  opened the chat has no link, and the reader is not asked.

What a reader must guarantee:

- **A request that leaves resolved items out must not touch the vendor's resolved archive.**
  Resolved tickets cost their own calls; the back office asks for them only when staff opt in.
- **One item per chat thread.** The vendor's agent app links each thread on its own, so the item
  id is the thread id.
- **Statuses per kind.** A ticket carries one of the five ticket states the contract lists, and a
  chat one of its two. Core validates every item against the strict item schema and those
  per-kind states; one item off-contract makes that whole section unavailable.
- **UTC timestamps ending in `Z`.** The schema accepts nothing else, such as an offset.
- **Absolute https links.** An item's link opens in the back office, so the schema accepts only a
  URL starting `https://`: an http, `javascript:` or `data:` link, or a slash-less `https:` form
  a browser would resolve against the back office's own origin, makes the section unavailable.
- **Errors carry a listed reason code.** Throw the port's support-history provider error with one
  of the codes in `SUPPORT_HISTORY_FAILURE_REASONS`, never free text. It may carry the original
  error as `cause`; core never reads, logs, reports or rethrows it.
  - `unauthorized`: the vendor refused the credentials.
  - `rate_limited`: the vendor throttled the call.
  - `timeout`: the vendor did not answer in time.
  - `unavailable`: the vendor was down or unreachable.
  - `not_found`: the vendor did not know the customer or requester.
  - `bad_response`: the vendor answered something unexpected.

  The route hands that code to the back office: an unavailable section carries `reason` (the
  listed code, `bad_response` for an off-contract answer, `unexpected` for anything else), and
  `null` otherwise. With no reader bound the route answers 503 with the reason `not_configured`.

  The code also goes to the log. A JavaScript adapter can still pass any text; core logs it as
  `unlisted reason`. Any other error that escapes, or a provider error whose `reason` throws when
  read, is logged as `unexpected adapter error`, nothing of it kept, not even its name.

The answer has a tickets and a chats section. Each one either carries its items, most recently
updated first, or says it is unavailable: its read failed. The tickets section reports a gap in
the email trail when the trail left no period that can be trusted: the reader was not asked, and
retrying does not help until the trail heals. A trail with a break that still leaves a window is
read as usual, so a failed read there is unavailable. The tickets section also says whether it is
complete: true only when every email the player held was searched, false when a break in the
trail or the cap of three previous emails left older ones out, so staff know an older ticket may
exist that the list does not show. The tickets section also says there is no email to match when
the account has neither an email nor an email change, and the chats section says the player is
not linked when there was nothing to ask. One section failing never hides the other; a failed
read's reason goes to the log only. Core caches the whole answer for 60 seconds per player and
per resolved setting, keeping its original fetch time, and limits each admin to 30 calls a
minute, cache hits included, so staff clicking around do not spend the vendor's API quota. The
default cache is in-process, so each replica fetches on its own; binding the Redis cache shares
it.

## Binding a vendor

An overlay plugin in the consumer's repo binds the provider, the history reader, or both.
Scaffold it with `/scaffold-plugin` and register it after the support-chat module.

## Not built yet

Erasing the vendor customer and its history under a data-rights request, and pushing history
updates instead of the cache, wait for those features to land in core.
