# Audit

Read this before adding a state-changing action or changing audit storage, events, or exports.

- Every mutation that changes player, operator, money, KYC, permissions, or configuration state must produce an audit record with actor, resource, outcome, and meaningful before/after state. Use a declared domain event after commit, or write through `AUDIT_WRITER`; money-path records join the business transaction.
- Every topic in `domainEventSchemas` is either in the audit plugin's `SUBSCRIBED_TOPICS` or classified (audited at source, or exempt with a reason) in `audit/contract/coverage.ts`; `tsc` fails on a new topic that is neither. Write at source when the record must commit with the change it describes. A topic written at source either stays out of `SUBSCRIBED_TOPICS`, or stays in it and its event payload carries `auditRecorded: true`, which the subscriber skips, so the record is never written twice.
- A safety net, not a substitute: an admin-guarded non-GET route (not a `view` grant) that returns without an audit write or a published topic in `AUDIT_WRITER.auditedTopics` gets one `admin.<resource>.<action>` row holding the route and the input's key names and hash (never the values), and any handler error other than a 401/403 gets a failure row (`server/runtime/admin-mutation-audit.ts`). It has no before/after and a failed write is only logged (fail open), so a route that changes state still audits that state itself.
- The actor on a player's `identity.user.registered` and `identity.user.login` rows is the player id, not the user id, so the exact actor filter by user id misses them. The `q` search still finds them, because it also matches a whole term against the user id in the recorded payload. With no player row, a login is recorded as an admin under the user id and a registration has no actor id (`packages/core/src/audit/plugin.ts`).
- `AUDIT_WRITER` is sealed. Only the audit module binds it; overlays and domains must not replace it.
- Every agent tool call and action execution through the MCP kernel that names a valid actor leaves exactly one audit record, a read included, carrying hashes of the input and output rather than the data; a precondition check is not audited. A call whose record cannot be written fails instead of returning data, so never reach an agent tool or action type around the kernel. The kernel's record says that a call happened; an action executor still audits the state it changed, like any other mutation (ADR-0042).
- Audit rows are append-only, enforced by `ENABLE ALWAYS` database triggers that deny UPDATE, DELETE and TRUNCATE on `audit_log` and `audit_outbox_rejected` to every role, in replica mode too. `audit_outbox` denies UPDATE and TRUNCATE and allows a DELETE only of a row whose content is kept: the same entry in `audit_outbox_rejected` under its outbox id, or chained in `audit_log` under its event id with equal fields. Triggers do not stop DDL, so the table owner can still `ALTER TABLE ... DISABLE TRIGGER`; run the app as a role that does not own the audit tables, and migrations as the owner. Never add update or delete behavior, and never invent a topic outside `domainEventSchemas`.
- A write through `AUDIT_WRITER` queues the record in `audit_outbox` inside the caller's transaction and takes no lock; the audit shipper appends it to the chain after commit, so `audit_log` lags the write by up to a poll. Never read `audit_log` back to decide what the write just did (a marker belongs in a business table); a test drains the outbox first (`flushAudit` in `@openora/testing`). `recordAuditInTransaction` is deprecated (use `enqueueAuditInTransaction`; removed in the next minor release) and still appends directly, taking the chain lock until its commit, in the transaction's own database: on a split main database it throws, so pass a transaction on the audit database ([ADR-0055](../adr/0055-audit-outbox-shipper.md)).
- The chain can live in a database of its own. Run the audit `migrate({ adminUrl, auditUrl, shipperUrl })` with `auditUrl` set to `AUDIT_DATABASE_URL` and `shipperUrl` to `AUDIT_SHIPPER_DATABASE_URL`, under the audit migration lock on the main database, so concurrent migrates take turns. It creates the audit database when missing and two login roles: the writer, from `auditUrl`, that may only connect to the audit database, read `audit_log` and append to it, and the shipper, from `shipperUrl` on the main database, the only role that may delete from `audit_outbox` and insert into `audit_outbox_rejected`; a migrate revokes those two grants from any other role that holds them. Each role is made with no SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS and has a connection limit of 20; the migrate refuses a url role that already holds one of those attributes, is a member of another role, has a member that inherits it or may SET it, is the main admin or app role, is the other audit role, or owns a database, or a schema, table or function in the main or the audit database. It knows the app role only from `DATABASE_URL`, so set that in the migrate's environment too, or the app role is not refused. The password is set from the url as a SCRAM verifier on every run, so a rotation is a migrate away; the verifier, not the password, reaches the server log under `log_statement = ddl`. The first split run revokes CONNECT on the main database from PUBLIC and grants it by name to every role that owns or holds a grant on one of its public tables; every run revokes it from the writer and grants it to the shipper. A role made later that only connects (monitoring, backup) needs its own `GRANT CONNECT`. Once split, the single-database migrate of that main database refuses to run; it checks again under the migration lock before it touches the guards, so it also refuses a split that landed while it waited.
- Set `AUDIT_DATABASE_URL` and `AUDIT_SHIPPER_DATABASE_URL` on every process that loads the audit plugin; the boot fails on the first without the second. The shipper appends as the writer and deletes the batch from the outbox as the shipper once the append has committed, so a crash in between ships the batch again and the append skips the event ids it holds. It refuses to ship while the main database still holds an `audit_log` whose last row (seq and hash) the audit database lacks: those legacy rows stay where they are until the [audit-copy runbook](#moving-the-chain-audit-copy) has moved all of them and fenced the old `audit_log`, and the shipper waits for it. `AUDIT_DATABASE_POOL_MAX` (default 3) sizes each of the two audit pools per process; keep replicas x `AUDIT_DATABASE_POOL_MAX` at or under 20, each role's connection limit. Other modules read the chain through `AUDIT_READER`, never the audit schema.
- `list`, `exportCsv` and `verifyChain` read the chain only, so they are eventually consistent: a record shows once shipped. `listMyRgHistory` also reads the player's pending outbox rows, so a player sees a limit change straight away. It leaves out a confirmed raise (`rg.limit.change_confirmed` with kind `increase`), whose `rg.limit.set` row from the same transaction already shows the new limit, so its total is below the count `list` gives for the same player. `verifyChain({ fromSeq, fromHash })` resumes from the last row an earlier run found intact, and fails at that row when it is gone or no longer hashes to `fromHash`. A job that stores the anchor also checks that the head `seq` it reads never falls below the one it stored: a chain cut back to before the anchor fails the anchored verify, but one cut back and regrown past it only shows there. `listMyRgHistory` gives a record its event id, queued or chained, so its id holds across the ship.
- `seq` is the authoritative order of the trail, assigned when the shipper appends. `created_at` is the time the record was queued in the business transaction, the business time of the change rather than its commit time (an event's `occurredAt` for a record mapped from one), so it can run out of `seq` order. Order by `seq`, never by `created_at`.
- The chain's unique indexes use `NULLS NOT DISTINCT`, so the minimum Postgres version is 15.
- Bets and wins are not copied into the audit log: `wallet_transaction` and `game_round` are the game-play and financial records, and database triggers keep them append-only (no delete; only status and settlement columns change, and a row in a final status stays final, a round's totals never shrink; a reversed stake leaves `bet_amount` only by landing in `reversed_amount`). Voids and large single bets or wins above the configured threshold are the significant events that are audited.
- Preserve the hash-chain protocol: serialize concurrent appends (the shipper's chain lock, backed by unique `seq`, `event_id` and `prev_hash`), include the full persisted record in the hash, and use a stable deep key order for JSON values. Hash a before/after value in the form jsonb stores: one with a `toJSON` method, a `Date` above all, is hashed as its `toJSON()` result, so a `Date` counts as its ISO string. Insert the final hash with the row, never as a later update. Rows appended before that rule hashed a `Date` as an empty object. Each hash rule is a version (1 hashed a `Date` as an empty object, 2 hashes it as its ISO string), and `audit_hash_epoch` in the chain's database records the `seq` each version applies from. It is append-only, and an insert must raise both the version and the `seq`. A row is checked under the version of the last epoch at or below its `seq`, version 1 before the first one. A chain with no epoch checks every row under the current version, or version 1 below the legacy date cutoff. A build refuses to append to or verify a chain that names a version it does not know. Only the owner of the audit tables, or a member of that role, records an epoch: migrate, which runs as that owner, and `--seal-hash-epochs` (see below). The writer role only reads them, and the app never records one. Migrate records the current version from `seq` 1 on an empty chain (on a split one only while the main `audit_log` is empty too, since a copy may still bring its rows, so run the first split with nothing appending to the main `audit_log`). When the latest epoch names an older version than the build, migrate records the current one from after the last `seq` the sequence reserved, under the chain lock, and moves the sequence past it, so a new hash rule needs only a version bump and a migrate. Until that migrate runs, a build with the newer version refuses to append to a chain whose latest epoch names an older one, so its rows wait in the outbox too; finish a split, through the fence, before deploying a bump, since a bump between the copy and the fence records different epochs in the two databases and the copy refuses. A build that knows only the older version refuses to append once that epoch exists, so its rows wait in the outbox until the new build ships them. A chain with rows and no epoch gets none from migrate: seal it before a build with a newer version deploys. A chain with rows from before the table has no epoch until it is sealed; until then `verifyAuditChain` in `packages/core/src/audit/service/audit.service.ts` takes an optional legacy date cutoff, a `seq`, in its place. A version 1 row, by an epoch or below the cutoff, whose hash does not match is retried with the exact `Date.prototype.toISOString()` strings in before and after read as empty objects (every subset of them, up to 12 such strings), accepted when one matches and counted in the verdict's `legacyDateRows`. The cutoff is a `seq`, not a time, because `seq` is assigned when the shipper appends and hashes the row while `created_at` is the enqueue or event time, so a row queued before the fix and appended after it would fall inside a time window. `seq` is covered by the hash. Without an epoch or a cutoff that puts a row under version 1, a mismatch is a break. Set the cutoff to the first `seq` appended by a process running the fixed rule in the env: record the chain's head `seq` just before the first such process starts there (audit-copy prints it as `seq:hash`) and use it plus one. The head of a chain moved by audit-copy is that value only when no process running the fixed rule appended to it before or during the move. A date in a row accepted this way is covered by no hash: the chain proves the rest of the row, not that value.
- A denial audit signal must come from a real backend request; a client-side route guard's redirect never reaches the server, so it is never a substitute. Every authorization denial emits the same event regardless of where it is thrown - a service-level check that denies before ever reaching a shared guard (e.g. `AdminGuard.assert()`) still needs its own explicit emit, not just the guard's.

## Runbook

**Forked chain.** Two rows sharing a `prev_hash` mean the chain forked, which the unique `prev_hash`
index should make impossible. Detect it by grouping `audit_log` rows on `prev_hash` and looking for a group larger than one.

Export the affected rows and their neighbours by `seq` as evidence before touching anything. Repair
only under a change ticket: disabling the append-only trigger is itself an audited change, so record
who disabled it, when and why in the ticket and the trail, re-enable it `ENABLE ALWAYS` in the same
session, and notify the regulator where the licence requires it.

**Growing outbox or rejected rows.** `auditOutboxBacklog(db)` returns the pending count, the age of the
oldest pending row and the rejected count. Nothing polls it for you: wire it into alerting and page
when the rejected count is above zero or the oldest pending age passes a few seconds. A pending age
that keeps growing means no shipper holds the lock or every round fails: check the `audit-shipper`
error logs and for a shipper transaction holding the lock. `AuditShipper` in
`packages/core/src/audit/service/audit-shipper.service.ts` takes a transaction-level advisory lock
on the 64-bit key `hashtext` gives for `audit_shipper`, so it shows in `pg_locks` only while a
shipper round runs. `pg_locks` splits that key into `classid` (high half) and `objid` (low half)
with `objsubid` 1, and a negative hash fills the high half, so compare the two halves joined back
into one 64-bit value, not `objid` alone. The row's `pid` is the shipper's open transaction in
`pg_stat_activity`.

A rejected row never reached the chain; its `error` column says why. A schema error means a mapping
produced a bad entry: fix it, and record the missing change from `entry` through `AUDIT_WRITER` under
a change ticket. `event_id already chained with different content` means an `audit_log` row under
that event id does not match the entry: treat it as possible tampering, compare the two, and keep
both as evidence. Rejected rows are never deleted.

**A shipper stuck on one row.** Every round fails on the same outbox row and the oldest pending age
keeps growing. A rejected row under that `outbox_id` with other content, next to an `audit_log` row
under its `event_id` with other content, means both were planted to launder the entry: the guard
keeps it pending on purpose. Export the outbox row, the rejected row and the chain row as evidence,
then resolve it under a change ticket as for a forked chain.

**Moving the chain (audit-copy).** `openora-audit-copy` (a bin of `@openora/core`) moves the legacy
`audit_log` of a main database into the chain's own database. It needs `DATABASE_ADMIN_URL` (the main
database's owner), `AUDIT_DATABASE_URL` (only its database name is used; the tool connects with the
owner's credentials) and, for `--drain-outbox`, `AUDIT_SHIPPER_DATABASE_URL`. Only `--apply` writes;
without it every mode is a dry run that reads and prints how many rows it would copy. Rows are copied
byte-equal and never recomputed, in batches of 1000 that each commit alone; the target's own head is the
cursor, so a crashed or repeated run copies only what is missing. The tool refuses a target whose head
is not the source's row of that `seq`, and every `--apply` run prints, for both databases, the row count
and the head `seq:hash`, and the verdict of the chain check it ran with its count of rows accepted by the legacy date rule.
`--legacy-dates-before-seq <seq>` sets that rule's cutoff; without it the rule is off and a legacy date row fails the check.

1. Run `migrate` with `auditUrl` and `shipperUrl`. It creates the audit database and marks the main one
   split. From here the shipper cannot append to the main database, so new records wait in
   `audit_outbox`. Keep the api and chat processes off `AUDIT_DATABASE_URL`: **never point a process at
   the audit database before the fence check below is green**. The shipper refuses to append until the
   main `audit_log` is fenced and the audit database holds its last row, so a process pointed there early
   only leaves records waiting in `audit_outbox`. If the tool still reports "target diverged", something
   else wrote to the audit database: stop and never drop it, since it may hold records a shipper already
   moved out of the outbox. Export both chains and resolve it under a change ticket as for a forked
   chain.
2. Run `openora-audit-copy` (dry run), then `openora-audit-copy --apply`, with the legacy writers still
   running. Rerun it to catch up; a failed run is simply rerun. Do this unfenced copy first so the fence
   in the next step holds its lock only for the last few rows.
3. Before the fence, run `verifyChain` on both databases; the fence step does not start until both are
   valid. Archive the output of every `--apply` run and these verdicts under the change record, and
   run `verifyChain` on both again after the fence and after a drain.
4. `openora-audit-copy --fence` (dry run: counts the rows, takes no lock), then `--fence --apply`. It
   needs the main database marked split. It locks the main `audit_log` against writers (5 second lock
   timeout: it gives up and changes nothing if a writer holds the chain, so rerun it). Before taking the
   lock it verifies the target's whole chain; under the lock it copies the last rows, compares count
   and head, verifies only the rows after the point the first check reached, and only then installs an
   `ENABLE ALWAYS` trigger that refuses every insert into the main `audit_log` and commits. A failed
   verification rolls the main transaction back and installs no fence. Exit 0 means the target is
   complete, the fence is in and the chain is intact. The fence lasts: a legacy insert fails with
   `audit_log moved to its own database`.
5. Point the api and chat processes at `AUDIT_DATABASE_URL` and `AUDIT_SHIPPER_DATABASE_URL`. The shipper
   now drains the queued outbox rows into the audit database.

To step back before step 5, stop every writer and every shipper and run `openora-audit-copy
--drain-outbox --apply`. It makes every refusal first (a split main needs `AUDIT_SHIPPER_DATABASE_URL`;
each row of the audit database must be in the main one with the same hash; no shipper may hold the
shipper lock), then closes the audit database first: in one short transaction under the chain lock it
commits a trigger that refuses every later insert (`audit_log_closed`), so a shipper or writer that
starts later fails on it, keeps its batch in the outbox and loses nothing. Only then does it lift the
fence, ship the outbox into the main `audit_log` and check the audit database again. The outbox must be
empty at the end: rows left behind mean a writer was not stopped, and the run exits 1 so you rerun it.
A row set aside into `audit_outbox_rejected` during the drain also exits 1 with the count: inspect that table. If a failure lands between closing the audit database and lifting the fence, main stays fenced, audit rows queue in `audit_outbox` and the shipper fails every batch until the rerun, so watch the outbox backlog. A shipper started despite the "stop every shipper" step can make `closeTarget` refuse with "roll forward only": nothing is lost, so stop the shipper and roll forward instead. A re-shipped batch (a failure between the chain insert and the outbox delete) is deduplicated by
event id. Lock waits give up after 5 seconds and the shipping session is bounded too; a rerun finds the
audit database already closed, which is expected and needs nothing. Its last step, under the audit
migration lock and only while the outbox is still empty, clears the split mark from the main database,
which then holds the chain again. Next run `migrate` without `auditUrl`: it puts back the outbox guard
that checks a deleted row against the chain. Then grant the app role `DELETE` on `audit_outbox` and
`INSERT` on `audit_outbox_rejected` again (split migrate revoked both from every role but the shipper)
and start the processes on the main database alone. Until then new records wait in `audit_outbox` and
nothing is lost. A drain that exits 1 leaves the mark, so the rerun is what clears it. Before any rerun
of a failed drain, check `audit_outbox_rejected`: a rerun counts only the rows it sets aside itself, so
a row the failed run set aside never fails it. The drain also refuses, before it changes anything, an
`AUDIT_SHIPPER_DATABASE_URL` that reaches another database than `DATABASE_ADMIN_URL`. The audit database stays closed
until its owner runs `DROP TRIGGER audit_log_closed ON audit_log` under a change ticket, which is the
step before any new copy into it. After the switch (rows exist only in the
audit database) there is no way back: roll forward only. The old rows stay in the main database until
the retire step below removes them.

**Retiring the main chain (`--retire`).** Once the switch has run in an env and the audit database is
the only chain anything appends to, `openora-audit-copy --retire` (dry run) then `--retire --apply`
removes the legacy chain from the main database. Take a snapshot of the main database first and keep
it for the rollback window. It refuses a main database that is not split or whose `audit_log` is not
fenced. The dry run compares, batch by batch, every main row with the audit database row of the same
`seq`, column for column, and prints the count. `--apply` first verifies the whole audit chain (pass
`--legacy-dates-before-seq` as for the copy), then, in one transaction on the main database under the
audit migration lock and the chain lock, with the main `audit_log` locked against writers, checks the
split mark and the fence again, compares every row again, prints both heads and drops the main
`audit_log` with its sequence, indexes and triggers, the `audit_outbox_entry_chained` and fence
functions, the `audit_actor_type` enum and the main database's audit migration table. Any difference
rolls it back and drops nothing. The outbox tables and their guards stay. A rerun finds nothing to
retire and exits 0. From then on the copy, fence and drain modes refuse, so the chain can no longer
move back into the main database; migrate keeps refusing the single-database mode on it. The copy
carries the hash epochs with the rows; retire refuses while the audit database lacks one the main
database holds, or holds a different one, and drops the main `audit_hash_epoch` with the chain.

**Sealing the hash version (`--seal-hash-epochs`).** A chain that held rows before `audit_hash_epoch`
existed gets its first epoch from this step, run once per env on the database that holds the chain
(the audit database once split, which needs `AUDIT_DATABASE_URL`). On a split main database it
refuses until the main `audit_log` is fenced and the audit database holds its head, or the main
chain is retired, so no row is still on its way. The dry run verifies the whole chain under the
configured legacy date rule (pass `--legacy-dates-before-seq` as for the copy), so a legacy row at or
after the cutoff is a break, and prints the `seq` the current version would start at, one after the
last row only that rule accepts (1 with none), and how many rows it accepted. A broken chain refuses; with no cutoff given, the refusal names `--legacy-dates-before-seq`. `--apply` runs the same check, then, in one transaction under
the chain lock, refuses if an epoch appeared meanwhile, checks the rows appended since the first
check and records the epoch from after the last legacy row of both. A chain with an epoch already
prints it and exits 0. Once a copy finds epochs in the audit database that the main database lacks
while main rows remain to copy, it refuses: those rows would land in a sealed chain. A chain drained back into the main database is sealed there with `--seal-hash-epochs` before it is split again. Once sealed in an
env, verify no longer reads the legacy date cutoff there; keep it configured until the main
`audit_log` is retired, since a drain back reads it.

**Known gap.** The app role can still divert a pending entry by copying it into
`audit_outbox_rejected` under its own outbox id and deleting it: the content is kept but never
chained, and only the rejected count shows it, which is why a rejected count above zero pages. A
separate shipper database role, the only one that may insert into the rejected table and delete
from the outbox, closes it ([ADR-0055](../adr/0055-audit-outbox-shipper.md)). With the chain in a
database of its own that role exists: the main database cannot compare a deleted row with the
chain, so its guard lets a delete through only from a session logged in as the shipper role
itself, not a member of it, that holds the shipper lock, and only the shipper role holds the
grants to delete or reject. Migrate refuses a shipper or writer role that has a member inheriting
it or allowed to SET it; the ADMIN-only membership PG16 gives the CREATEROLE admin that made a
role passes. The gap
stays open in the single-database mode.
