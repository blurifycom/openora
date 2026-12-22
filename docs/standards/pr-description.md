# PR description

The one rule for a pull request description in this repo. Read it before writing or reviewing one. The template, the delivery workflow and any skill that writes PR text point here; none of them owns a rule.

A description lets a reviewer approve without reading the diff, and every claim in it can be checked. Four sections are always there. The rest appear only when the change triggers them, or when you add one by hand. A section that does not apply is left out, never kept as an `N/A` heading.

## Shape

- First line: the bare ticket key, or `Closes #<issue>`.
- When a diagram marks what changed, the legend line `🟩 added · 🟨 changed · 🟥 removed` comes once, above `## Goal`.
- Then the always sections in the order below, then the triggered ones.

## Always

| Heading              | What goes in it                                                                                                                                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `## Goal`            | One or two sentences, at most 60 words: the problem and the result after this PR. Prose is fine here.                                                                                                                                                                   |
| `## Decisions`       | One bullet per call the issue did not settle: `- **Chose:** X. **Instead of:** Y, because <one clause>.` Add `**Set by:** Z.` only when a person or a document settled it, never a team or role name as filler. No real choice: one bullet saying the issue settled it. |
| `## What was tested` | The riskiest two or three hostile cases tried, one bullet each, no lead-in line. Never "green", a test count or a list of test files: the checks and the diff show those.                                                                                               |
| `## Consumer impact` | Which exports, routes, events or config fields change for a consumer, and whether that is backward compatible or breaking.                                                                                                                                              |

## Triggered sections

Add a section when its trigger fires. You may also add one by hand when it helps the reviewer.

`## Why` has no trigger. Add it for a fix, with the bullets `Found:` (report, CI, a consumer), `Cause:` (and the module or package it lives in) and `Reproduced:`, or for a temporary CI change, ending with `Revert when: <condition>`. Leave it out when Goal already says why.

| Heading                        | Appears when                                                                           | What goes in it                                                                                                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `## Risk`                      | The PR carries a money, compliance, auth, sealed or shared risk label                  | `Not covered:` what no test reaches. `Revert leaves:` the state a revert leaves behind. `Dropped findings:` each review finding not fixed, with why; security ones as a count only.                                                   |
| `## Migration`                 | A database migration file is added or changed                                          | Per file: the lock each statement takes, time and rows on seeded test data (else "not measured"), data loss yes or no, the expand and contract step, whether the previous release runs on the new schema, backfill and rollback plan. |
| `## Data model`                | A table schema changes                                                                 | One erDiagram: the changed tables plus one foreign key away, keys and marked columns only.                                                                                                                                            |
| `## Env`                       | A config field or env variable is added, changed or removed                            | Per field: name, Lives in, Set in, Default, Copy value from, and a bold "Before release:" bullet. Set in and Copy value from name a role or a public doc, never a host, URL or vault path. Never a value.                             |
| `## Endpoints and permissions` | A route contract, router or module plugin changes                                      | A flowchart from caller to endpoint, the guard and role on the edge, the response and new status codes in the node, and "backward compatible" or "breaking".                                                                          |
| `## Event and audit flow`      | An event, the outbox or an audit write changes                                         | Producer, outbox write, "after commit +lag ms", handler, each sink.                                                                                                                                                                   |
| `## State machine`             | A status or state value is added or removed                                            | One stateDiagram-v2 with the states and moves that changed.                                                                                                                                                                           |
| `## Trace`                     | Same as Endpoints and permissions                                                      | One gantt per changed or added procedure, plus queries and indexes when a query is new. See "Trace" below.                                                                                                                            |
| `## Package size`              | The size report flags a delta                                                          | The size before and after for each flagged subpath, and any new runtime dependency.                                                                                                                                                   |
| `## Performance`               | The `perf` label is set, or a hot path changes: wallet, ledger, session or game launch | Players reached, p95, CPU and RAM before and after, queries per request at 1, 10 and 100 items. No dedicated runner yet: "not measured".                                                                                              |
| `## Sample output`             | A script, CLI, generator or the scaffolder changes                                     | The real output of one run, trimmed to what the reviewer needs.                                                                                                                                                                       |
| `## Breaking change`           | A route contract, event payload, port or exported type is removed or narrowed          | What breaks for a consumer and the migration path. The author judges this; the classifier only suggests it when a package export is removed.                                                                                          |

`## Evidence` (videos of a UI change) never appears here: this repo is headless. Consumer repos use it.

## Labels

Labels are set by the classifier. An agent may add a label with a reason in the body, never remove one. Only a maintainer sets `risk:low` on an untriaged PR.

`pr-triage` sets the `semver:*` label to the level the classifier requires and only ever raises it: a missing or too-low label is replaced, a higher one an author set stays. Raise it by hand when the change breaks a consumer in a way the classifier cannot see, and remove it to let the next run recompute a lower level. `pr-triage` posts no comment; its job summary lists the labels, the files that set them, and the description check. `semver:major` also needs a non-empty `## Breaking change` section. The compat job fails a PR that removes or narrows a generated catalog entry unless it carries `semver:major`.

| Label                 | What it means for review                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `risk:money`          | Touches a balance, ledger, payment or bonus money path. Two approvals, one from the owning team, none from the author.                                                                           |
| `risk:compliance`     | Touches KYC, responsible gambling, AML or geo. Two approvals, one from the owning team, none from the author.                                                                                    |
| `risk:sealed`         | Touches a sealed service or its binding. Two approvals, one from the owning team, none from the author.                                                                                          |
| `risk:auth`           | Touches identity, sessions, the admin guard or guard calls. One owner approval besides the usual one.                                                                                            |
| `risk:shared`         | Touches shared contracts, the kernel, the plugin host, the database layer or the app factory. One owner approval, who also names the category above that applies.                                |
| `risk:low`            | Docs only, tests only, or a lockfile-only bump, and no other risk label. The usual review.                                                                                                       |
| `untriaged`           | A path matched no rule, or the file list could not be read. A maintainer sets the category before review.                                                                                        |
| `migration`           | A migration file changed. The Migration section is required.                                                                                                                                     |
| `migration:dangerous` | The migration analyzer flagged a statement, such as a locking index or a dropped column. One owner approval.                                                                                     |
| `size`                | The size report flagged a delta. The Package size section is required.                                                                                                                           |
| `perf`                | Set by hand or by a hot path. The Performance section is required.                                                                                                                               |
| `breaking`            | A consumer-facing contract breaks. The Breaking change section is required.                                                                                                                      |
| `semver:patch`        | Bot-set, an author may raise it. Breaks nothing and adds no migration, route, event, adapter port or config field: docs, tests, fixes.                                                           |
| `semver:minor`        | Bot-set, an author may raise it. Adds a migration, route contract, event schema, adapter port or config field, and breaks nothing.                                                               |
| `semver:major`        | Bot-set, an author may raise it. Removes or narrows a public surface, or drops, renames or retypes a column, or makes one NOT NULL without a default. Needs a non-empty Breaking change section. |

## Find the required sections

Run `pnpm pr:classify --base origin/dev --head HEAD --markdown`. It lists the labels, the files that set each one, and the triggered sections. Write the always sections plus every section it lists. On the PR, the triage job summary says the same.

## Writing rules

- Every section but Goal is bullets or a table. A paragraph fails the description check.
- A reviewer reads the whole description in 30 seconds: at most 150 words outside tables, diagrams and code.
- At most three bullets per section and 40 words per bullet, only what a reviewer needs to approve. More points go in a table; tables, diagrams and code blocks have no limit.
- Say each thing once. Goal says what and why, Decisions only the calls a reviewer would question, What was tested only the hostile cases.
- Simple technical English, in the style of ASD-STE100: common words, one meaning per word, active voice, present tense, short sentences. A reader with English as a second language understands it at first read.
- One idea per bullet, the overall picture before the details.
- No code, paths or symbol names in prose. Diagrams and tables may name what they show.
- No `<details>` folds.
- What nobody measured stays visible as a bullet: `- not labelled`, `- not measured`, `- not traced`. A note under a diagram, such as backward compatible or breaking, is a bullet too.
- This repo is public: no internal URLs, hosts, operator or customer names, ticket URLs or personal data. Every number comes from a local run on seeded test data, with no ids, emails, amounts or hosts.
- Never a placeholder: a section with only `N/A`, `TBD`, `-`, an empty bullet or a comment counts as missing.

## Diagrams

- **Diagrams.** Always horizontal (`flowchart LR`, an `erDiagram` or `stateDiagram-v2` with `direction LR`), the request path one diagram however wide. Nodes named by what they do in plain words. No theme or `style` lines; what changed carries `classDef added fill:#3fb95033,stroke:#3fb950,stroke-width:2px`, `classDef changed fill:#d2992233,stroke:#d29922,stroke-width:2px` or `classDef removed fill:#f8514933,stroke:#f85149,stroke-width:2px,stroke-dasharray:4`, with the legend line `🟩 added · 🟨 changed · 🟥 removed` once at the top, above Goal, never under each diagram. A changed node or edge shows the change itself (`before -> after`, `+field -field`), never a bare "changed". The Request path shows the caller, every middleware and gate in order, the handler, each service, port, store and adapter, then the status and the total; every step has its ms and every arrow says what crosses it, from the trace span, else the code, else `not labelled`. The Data model shows the changed tables plus one foreign key away, keys and marked columns only. A status added, removed or moved gets a State machine.

## Trace

- The content comes from a real run, never by hand. CI's "Backend trace report" step writes a job summary that compares every procedure against `dev` on each PR. Copy the gantt for each changed procedure from there.
- Locally, the integration suite records a span per request, oRPC step and pg query into `packages/testing/trace-results/`. `node packages/testing/scripts/trace-report.ts packages/testing/trace-results [<baseline dir>] --gantt <procedure>` prints the gantt: row and advisory locks as red bars, writes as light bars, statements new since the baseline prefixed `+`.
- Queries and indexes: the index each new query uses, any N+1, and queries added per request. No run: the bullet `- not traced`. A removed procedure: `- removed, nothing to trace`.

## External contributors

A fork gets no agent help. Write the description by hand:

1. Keep the four headings from the template and fill each one with bullets.
2. Wait for the triage check on your PR. Its job summary lists the labels and any extra section the change needs. Add those sections with the exact heading.
3. Edit the description when the check names a missing or empty section. You do not need to set labels.

A complete small fix PR. Copy it without the quote marks:

> Closes #123
>
> ## Goal
>
> The leaderboard page skipped the last player when the list ended on a full page. Now every player shows.
>
> ## Decisions
>
> - The issue settled the approach.
>
> ## Why
>
> - **Found:** a bug report from a player.
> - **Cause:** the leaderboard module rounded the page count down.
> - **Reproduced:** a list of exactly two full pages lost its last row.
>
> ## What was tested
>
> - A list that ends exactly on a page boundary returns every player.
> - An empty list returns one empty page, not an error.
>
> ## Consumer impact
>
> - None. Same route and response shape, backward compatible.

## Agents

The `pr-description` skill, when installed, reads this file and writes only the judgment lines. Without it, write the sections by hand in the same shapes.
