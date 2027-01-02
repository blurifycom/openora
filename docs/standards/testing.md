# Testing

Detail for the testing lines in `conventions`. Read this before adding or restructuring a test.

## Pick the tier

Pick the outermost tier that reaches the behaviour. A test earns its keep by running real code, not by being cheap.

- **A new or changed route** -> one E2E in `packages/testing/src/__tests__/<flow>.e2e.test.ts` through `bootTestApp`: the real Hono + oRPC app against real Postgres, vendors doubled at the port. Cover the happy path and one hostile path (unauthorized, wrong owner, repeated call on a money path). This is the acceptance artifact for the route; the review's request trace reads it as proof.
- **A service or query that touches the database** -> `<name>.int.test.ts` against `createTestDb`. Only when the behaviour is not reachable through a route.
- **A pure function** - parser, resolver, mapper, money calculation -> co-located `<name>.unit.test.ts`. Small and complete: every branch.
- **Never** an in-process test that mocks the database, a repository, or a sibling service. It proves a call order, not a result, and it is the test class a reviewer deletes.

## Tiers

- **Co-locate as `__tests__/<name>.<tier>.test.ts` (Vitest)**, tier one of `unit`, `int`, `e2e`. Each tier's Vitest config picks up only its own suffix, and `oss-module-shape/layer-file-naming` refuses a `__tests__/` file without one.
- **A file that calls `createTestDb`/`createTestRedis` is named `<name>.int.test.ts`** (or `.e2e.test.ts` in `@openora/testing`) and runs in `test:integration` (needs docker Postgres + Redis); `test:unit` is the infra-free suite and stays a ~4s loop. Lint-enforced by `oss-module-shape/int-test-file-naming`.
- **Name a test for the behaviour it verifies, never a client ticket id.** openora is public; a downstream client's Jira key does not belong in a file name, comment, or `describe()`/`it()` title. Enforced by `pnpm check:hygiene` (`tools/lint/verify-oss-hygiene.ts`).
- The end-to-end tier lives in `@openora/testing` (`bootTestApp` against a real database). Each run migrates a template database from zero and `setupTestDb` clones it, so an edited migration needs no reset.
- `@openora/testing` runs at most two Vitest workers: its eight Redis databases are split into two slices, and a third worker would flush another's. The integration tier of core runs up to seven, one Redis database each, and refuses to start with more. Build before `pnpm test:integration`, because extension loading resolves compiled plugins and `@openora/testing` imports core from its `dist`: on a stale build the suite tests the old code.
- Each `bootTestApp` owns a Redis database, so two apps in one test do not see each other's events. Pass the first app's `redisUrl` to the second as `sharedRedisUrl`.
- Give each worktree that runs the integration tier at the same time its own Redis through `TEST_REDIS_URL`. Two runs on one server pick the same logical databases, and each flushes the other's.
- When the full `pnpm verify` times out on a loaded machine, run it with `TURBO_ENV_MODE=loose OPENORA_TEST_POOL_SIZE=3 TURBO_CONCURRENCY=1`. Without the loose mode Turbo drops `OPENORA_TEST_POOL_SIZE`, which sizes only core's integration tier.
- The build compiles everything under `packages/core/src` into the published `dist`, and `src/testing` is a public export. A helper only core's own tests need lives under `__tests__`, which ships in `dist` too but which no export reaches.

## What is real, what is doubled

- **Anything that touches the database is tested against real Postgres** - `createTestDb([migrate])` (`@openora/core/testing`) gives the file its own ephemeral database; `createTestRedis()` gives it a per-worker Redis logical DB. Never fake a query builder: a mocked chain proves a call order, not a result, so it misses the regressions that matter (unique-index dedupe, `FOR UPDATE` under concurrency, conditional atomic updates, cache invalidation).
- **What stays mocked:** external vendors (PSP, KYC, email, SMS, better-auth) and cross-module ports (`WALLET_COMMANDS`, `IdentityReader`, `EventBus`, `Logger`) - via one shared doubles module in `packages/core/src/testing/` (the `mock` helper plus event bus, audit writer and admin guard doubles, added back with the first test that needs them), never a hand-rolled one in the test file. Engine (`server/**`) tests cannot import a domain schema (ADR-0024/0025), so they use the in-process implementations re-exported from `@openora/core/testing`.
- Every tier binds the drivers production binds (ADR-0039) - there are no in-process broker/queue/cache/rate-limiter doubles to fall back to.

## How to write them

- **Test behaviour, not implementation** - assert the resulting rows, cache state, and return value, not that a builder method was called: `expect(await service.get(id)).toEqual(user)`, not that `db.select` was called. A mocked builder chain proves a call order, not a result: give each file a real Postgres through the test database helper in `packages/testing/src/db.ts`, double only external ports through the shared `mock` helper, and assert the typed error a service throws.

- **Cover new logic as part of the change** - unit for pure fns; always include authz negatives, in the route's E2E.
- **Every test catches a regression no other test catches.** Before adding one, name the bug it fails on; if an existing test already fails on that bug, do not add it. Cover a behaviour once, at the outermost tier that reaches it: an E2E that proves a refusal makes a unit or integration test of the same refusal redundant. Add the inner-tier test only for a branch, input or side effect (event, audit, ledger row) the outer one cannot reach. Pure-function tests stay branch-complete; this rule is about repeating one outcome across tiers.
- **Deterministic and isolated:** no shared mutable state, no real network, seedable data. Real-infra suites stay parallel-safe - own your database and Redis keys, never assume an empty shared one. Seed your own rows with fresh ids and assert only on them, never on a count of the whole table. No truncate.
- **Seed fast:** one batch insert per table, and independent seeds in parallel.
- **Compare money as strings** with `moneyEquals`. `toBeCloseTo` on a balance turned into a number hides an error in the smaller decimals.
- **Give `vi.waitFor` and `expect.poll` an explicit timeout**, 15 seconds for work that goes through a queue. The default is one second, too short under a parallel run.
- `@openora/testing` is test-only. Never import it from production code or point `TEST_DATABASE_URL` at a real or development database: it creates and drops databases on that server.
- Run one file or dir with `pnpm -F @openora/core exec vitest run <path>`; find the tests touching a file with `pnpm -F @openora/core exec vitest related <path> --run` (add `--config vitest.integration.config.ts` for the integration tier, or run it in `@openora/testing` for E2E). Without that config, `vitest related` on a file only integration tests cover finds nothing and still exits 0, so check that the output names a test file.
