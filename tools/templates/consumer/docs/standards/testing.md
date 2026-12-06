# Testing

Read this before adding or restructuring a test.

## When a test is written

A feature or fix PR carries **its own tests**, written in the same branch from the manual
verification pass that proves the change works. There is no separate test PR.

Before the PR opens:

1. Drive the change against the running stack. Reach for the **Playwright CLI** first
   (`playwright-cli`, or a throwaway spec that clicks through the flow) - it costs a fraction of
   the tokens a browser MCP does. Use a browser MCP only for a live console or network read the CLI
   cannot give you. No videos in this pass, except a fix's "before" clip, recorded on the base
   branch when you reproduce the bug: the code can still change before review is clean. Every changed screen gets the
   `ui-verify` skill's screenshot review: four shots (mobile and desktop, light and dark), each
   read for layout defects and given a PASS or FAIL line. Screenshots are for the agent, videos
   for the reviewer.
2. Capture the evidence once, on the final commit, after the tests are green and review is clean:
   one clip per acceptance criterion with its whole flow in one take, from the screen the user starts
   on to the outcome it names (never a few seconds of the end state), plus a "before" clip
   recorded on the base branch on a fix (`ui-verify` "Video evidence"); a change that only alters how a
   screen looks gets before and after screenshots instead. Run every browser spec that drives an AC in one command with video on
   (`test.use({ video: 'on' })` or the repo's record switch); `playwright-cli` with `video-start` /
   `video-stop` only for an AC no spec drives. An API-only AC still gets its row, with sample
   request/response output instead of a clip.
3. Attach that evidence **to the PR description**, not only to your report - a reviewer confirms a
   change by looking at it.
4. Write the tests that pass exercised, in this branch, at the tier the table below names. Include
   the hostile paths and the authz negatives. A fix carries the test that fails without it.

A changed behaviour with no test is a review `[WARN]`, never a `[BLOCK]`, except on the paths below.

## Tests that catch the bug

A test that still passes when the code it covers is broken checks nothing.

- **Red first, every test.** Run each new test against the code before the change (the base commit, or the changed line reverted) and watch it fail for the reason its title names. A test that passes there is deleted or rewritten. The tester's report names that run per test: the command, the commit and the failing assertion. A test of a new function goes red against a stub that returns a wrong value, never only on a missing import or a type error.
- **Mutation on the risky paths.** On a money, KYC, responsible-gambling or authz path, break each changed check on purpose (flip a condition, move a boundary by one, drop an owner check, change the sign of an amount) and run the tests: at least one must fail. The tester lists each break as a mutation row in its verdict table; a break no test catches on those paths holds the PR until a test catches it. Where the repo has a `test:mutation` script, it does the breaking for you; the repo-wide mutation score is shown, not a gate.

## Pick the tier

Pick the OUTERMOST tier that can reach the behaviour - a test earns its keep by running real code,
not by being cheap.

| What you changed                                              | Tier                                          |
| ------------------------------------------------------------- | --------------------------------------------- |
| A screen, a form, a player/admin journey                      | Browser E2E (`apps/e2e/tests/<app>/**`)       |
| An API route, an overlay, a vendor adapter, anything with SQL | API E2E (`apps/e2e/tests/api/**`)             |
| A pure function - parser, resolver, mapper, money calculation | Unit (`src/__tests__/<name>.test.ts`, Vitest) |

The API tier drives the real API over HTTP against real Postgres, with each external vendor
replaced by a stub HTTP server the API is pointed at by env. It is the default tier for
`apps/api/src/extensions/**`: an overlay is wiring, and wiring is exactly what a unit test skips.

## What is real, what is doubled

- **Anything that touches the database is tested against real Postgres.** Never fake a query
  builder: a stubbed chain proves a call order, not a result, so it misses the regressions that
  matter - a unique-index conflict, a wrong `where`, a lost race, a rollback that never happened.
- **External vendors are stubbed at their HTTP boundary** (a `node:http` stand-in the API's
  base-URL env var points at), never by mocking our own adapter - a mocked adapter skips exactly
  the wiring the test exists to check. Every vendor adapter therefore accepts a base-URL override.
- **A spy assertion is never the point of a test.** `expect(client.x).toHaveBeenCalledWith(...)`
  only restates the line above it. A spy may stand in for an outbound vendor call, never for the
  thing under test.

A test asserts the outcome the caller sees, never the call order of a mocked builder chain. A
service test reads the row back through the service against real Postgres; the harness and the
stub-vendor helpers live under `@openora/testing`.

## How to write them

- Test behavior, not implementation - tests must survive a safe refactor (assert outputs, not
  private caches).
- Cover the change in the same PR as the change; always include the authz negatives, in the
  route's API E2E.
- Every test catches a regression no other test catches. Before adding one, name the bug it fails
  on; if an existing test already fails on that bug, do not add it. Cover an outcome once, at the
  outermost tier that reaches it; add an inner-tier test only for a branch, input or side effect
  (event, audit, ledger row) the outer one cannot reach. Pure-function tests stay branch-complete.
- Drive a vendor's inbound side the way the vendor does: post the real webhook shape to the real
  route with a signature the stub's key material produces. Never call the adapter directly.
- Deterministic and isolated: no shared mutable state, no real outbound network, seedable data.
  Own the rows a test creates and clean them up - the API suite shares one database.

## Where a check lives

- Boundaries, rule matrices, rounding and number formatting go to the unit test of the pure function that decides them. A browser spec takes one happy path and the refusal the user sees, and never loops over inputs, coins, chips or limits that a unit test already covers.
- A pure function's unit test is branch-complete: every guard (zero, negative, missing or unparseable input) and each side of every boundary, including the one-cent edge.
- Layout, overflow and spacing are the visual-regression baselines' job (the repo's screens list), not bespoke pixel maths in a spec. A spec measures a bounding box only for one deterministic relation a screenshot cannot show (A sits above B), with no magic tolerance.
- A behaviour both viewports render with the same component is asserted once, at the mobile viewport; the desktop spec does not repeat it.

## How an assertion reads

- **One behaviour per test.** The title states that behaviour and only that; an "and" in a title means two tests. A step does not re-assert a flow another test already covers.
- **The title matches the code.** The assertion proves exactly what the title claims: "usable by keyboard" reaches the control with Tab, never with `locator.focus()`; "blocks a swap" asserts the refusal, not an unrelated field.
- **Exact when the value is known.** A known number, string or state is asserted with an equality matcher (`toBe`, `toEqual`, `toHaveText`). A range, regex or `toContainText` stands in only for a value that genuinely varies, and the test says which part varies by its name.
- **No fallback on a value an assertion needs.** A missing element or row fails the test: assert it exists, then use it. Never `?? 0`, `?? ''` or a default object, and never assert two values are unequal when one of them is derived from the other.
- **Wait on state, never on time.** No `waitForTimeout` or sleep: wait for the text, the response or the state the user sees.
- **Every artifact is asserted.** A screenshot is a `toHaveScreenshot` baseline or it is not in the test; a debugging screenshot or log stays out of the commit.
- **An environment precondition is not a test result.** A probe of the stack (a seeded item, a feature that may be off) goes in a fixture or a `test.skip` with the reason, never in an `expect`.
- **No dead setup.** Every player, row and helper call a test makes is used by its assertions; delete the rest.

The lint enforces the mechanical part as warnings in test files (`openora-tests/*` in the shared oxlint config): `waitForTimeout`, a screenshot written to a path, `locator.focus()` in a spec, and a `??` or literal `||` fallback inside `expect()`.
