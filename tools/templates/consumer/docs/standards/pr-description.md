# PR description

The one rule for a pull or merge request description in this repo. Read it before writing or reviewing one. The `deliver` skill, the conventions and any skill that writes PR text point here; none of them owns a rule.

A description lets a reviewer approve without reading the diff, and every claim in it can be checked. Four sections are always there. The rest appear only when the change triggers them. A section that does not apply is left out, never kept as an `N/A` heading.

## Shape

- First line: `Closes <KEY>-n`, or `Refs <KEY>-n` when the PR does not finish the ticket (`docs/agents/issue-tracker.md`).
- A paired OSS change: the OSS PR url as the dependency, and nothing else about the OSS repo. The OSS repo is public, so its PR never names or links this repo or the operator.
- When a diagram marks what changed, the legend line `🟩 added · 🟨 changed · 🟥 removed` comes once, above `## Goal`.
- Then the always sections in the order below, then the triggered ones.
- The repo's own PR or MR template wins on section names when it has one.

## Always

| Heading              | What goes in it                                                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `## Goal`            | One or two sentences: the problem and the result after this PR.                                                                                                                                                                                                           |
| `## Decisions`       | One bullet per call the ticket did not settle: `- **Chose:** X. **Instead of:** Y, because <one clause>.` Add `**Set by:** Z.` only when a person or a document settled it, never a team or role name as filler. No real choice: one bullet saying the ticket settled it. |
| `## Why`             | A fix: the bullets `Found:`, `Lives in:`, `Cause:`, `Reproduced:`. Anything else: at most three bullets.                                                                                                                                                                  |
| `## What was tested` | The riskiest two or three hostile cases tried, one bullet each, no lead-in line. Never "pipeline green", a test count or a list of test files.                                                                                                                            |

## Triggered sections

Read the diff and add a section when its trigger fires. You may also add one by hand when it helps the reviewer.

| Heading                        | Appears when                                                                | What goes in it                                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `## Evidence`                  | A screen, component, style or user flow changes                             | See "Evidence" below.                                                                                                                                                                            |
| `## Risk`                      | A money, KYC, responsible-gambling or authz change                          | `Not covered:` what no test reaches. `Revert leaves:` the state a revert leaves behind. `Dropped findings:` each review finding not fixed, with why; security ones as a count only.              |
| `## Migration`                 | A database migration is added or changed                                    | Per file: the lock (from the SQL), time and rows on seeded test data (else "not measured"), and "Data loss:" for a drop, a type change or a removed enum value.                                  |
| `## Data model`                | A table schema changes                                                      | One erDiagram: the changed tables plus one foreign key away, keys and marked columns only.                                                                                                       |
| `## Env`                       | A config field or env variable is added, changed or removed                 | Per field: name, Lives in, Set in, Default, Copy value from, and a bold "Before release:" line. Set in and Copy value from name a role or a doc, never a host, URL or vault path. Never a value. |
| `## Endpoints and permissions` | A route, contract, guard or permission changes                              | A flowchart from caller to endpoint, the guard and role on the edge, the response and new status codes in the node, and "backward compatible" or "breaking".                                     |
| `## Event and audit flow`      | An event, the outbox or an audit write changes                              | Producer, outbox write, "after commit +lag ms", handler, each sink.                                                                                                                              |
| `## State machine`             | A status or state value is added or removed                                 | One stateDiagram-v2 with the states and moves that changed.                                                                                                                                      |
| `## Trace`                     | Same as Endpoints and permissions                                           | One gantt per changed or added endpoint from real spans of a local run, plus queries and indexes when a query is new. No run: "not traced".                                                      |
| `## Performance`               | A hot path changes, such as a bet, a settlement, a session or a game launch | Players reached, p95, CPU and RAM before and after, queries per request at 1, 10 and 100 items. Not run: "not measured".                                                                         |
| `## Sample output`             | A script, CLI or generator changes                                          | The real output of one run, trimmed to what the reviewer needs.                                                                                                                                  |
| `## Breaking change`           | A route contract, event payload or shared type is removed or narrowed       | What breaks and the migration path.                                                                                                                                                              |

## Evidence

- A table `Flow | Before | Now | AC`, one row per ticket AC. Each clip shows the whole flow of its AC in one take, from the screen the user starts on to the outcome the AC names, never a few seconds of the end state.
- The AC cell names the criterion and its verdict: PASS, FAIL or UNCHECKED. The Before clip only on a fix. Test accounts only, with the login restored or typed before recording starts.
- A look-only change shows Screenshots before | after side by side instead. An API-only AC gets its row with a sample request and response instead of a clip. How to record: `docs/standards/testing.md` and the `ui-verify` skill.

## Writing rules

- Bullets only, at most three text bullets per section, only the ones a reviewer needs to approve. Diagrams and tables do not count toward the three.
- Plain, short sentences, one idea per bullet, the overall picture before the details.
- No code, file paths, symbol or job names or SQL in prose; env names only in Env. The diff tab has those.
- No `<details>` folds.
- What nobody measured stays visible: "not labelled", "not measured", "not traced". Never invent numbers or traces.
- No secrets, internal hostnames or personal data. Every number comes from a local run on seeded test data, with no ids, emails, amounts or hosts.
- Never a placeholder: a section with only `N/A`, `TBD`, `-`, an empty bullet or a comment counts as missing.

## Diagrams

- **Diagrams.** Always horizontal (`flowchart LR`, an `erDiagram` or `stateDiagram-v2` with `direction LR`), the request path one diagram however wide. Nodes named by what they do in plain words. No theme or `style` lines; what changed carries `classDef added fill:#3fb95033,stroke:#3fb950,stroke-width:2px`, `classDef changed fill:#d2992233,stroke:#d29922,stroke-width:2px` or `classDef removed fill:#f8514933,stroke:#f85149,stroke-width:2px,stroke-dasharray:4`, with the legend line `🟩 added · 🟨 changed · 🟥 removed` once at the top, above Goal, never under each diagram. A changed node or edge shows the change itself (`before -> after`, `+field -field`), never a bare "changed". The Request path shows the caller, every middleware and gate in order, the handler, each service, port, store and adapter, then the status and the total; every step has its ms and every arrow says what crosses it, from the trace span, else the code, else `not labelled`. The Data model shows the changed tables plus one foreign key away, keys and marked columns only. A status added, removed or moved gets a State machine.

## Agents

The `pr-description` skill, when installed, reads this file and writes only the judgment lines. Without it, write the sections by hand in the same shapes.
