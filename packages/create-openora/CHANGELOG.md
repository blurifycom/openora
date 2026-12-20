# @openora/create

## 1.0.0-rc.0

### Minor Changes

- 4ca7f87: Consumer `ship` and `planner` deliver one ticket as one pull request however big it is: a story shipped by its key is one PR for its whole scope, a sub-task one PR for itself. The planner no longer replies `Split:` and `ship` no longer creates `ship-slice` sub-tasks or stacks slice PRs; splitting is a person's call, made with sub-tasks. The `create-pr` description is now a review pack: the ticket key, "How it was checked", then only the sections whose trigger fires (architecture diff, request path, business logic, endpoints, queries and trace, data, e2e steps, AC to evidence, decisions, rollout, video, review guide).
- 1e97c5d: The consumer template drops these agents: builder, compliance-reviewer, debugger, deployer, expert, quality-reviewer and security-reviewer. It drops the enhance-prompt skill. The ship, create-pr, fix-pipeline and fix-review-comments skills are stubs for one release and point to deliver and babysit.

  `tools/sync-agents.mjs` now deletes a retired file only when it matches the last render, and warns otherwise.

  An upgrade without a recorded render hash (any earlier release) keeps the retired files and names them: delete them by hand.

- 43f1713: Consumer `ship` runs the `review` skill as its self-review before the push and opens the MR only on APPROVED, so people reviewing the MR read it by hand instead of running another AI review. Threads from the forge's AI review count like a person's, and `ship` never merges: `docs/agents/forge.md` says who does. The testing standard adds that a deliberately broken money, KYC, responsible-gambling or authz check must fail at least one test.
- c522b3f: Consumer agent rules, skills and subagents now ship tests in the same pull request as the change or fix, instead of a separate stacked test pull request. `tester` writes the E2E specs after its manual pass, `builder` writes unit tests for pure logic, and the description ends with a "Tests" list of what was added. A changed behaviour with no test is a review `[WARN]`, never a `[BLOCK]`.

### Patch Changes

- 12a1b00: Consumer `ship` no longer drafts a Slack notice after opening the MR. The forge integration announces new MRs, so the draft only duplicated it.
- c7f4305: Install telemetry (boot, heartbeat, scaffold) now goes to its own Umami website instead of the public demo's, so demo traffic stats no longer count installs as visitors. Same collector URL, same payload, same opt-outs.
