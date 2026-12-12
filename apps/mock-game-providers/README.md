# Mock game providers

Development-only simulator of ten neutral vendor protocols. An operator building a game integration uses it to
exercise a catalogue, a launch, a pull or push settlement, a reconciliation report, and the callback signatures a
vendor can require. It binds loopback only, keeps every round in memory, and is never deployed: the boot refuses
production unless `MOCK_ALLOW_PROD` is set on a throwaway host.

A pull settlement is computed by the simulated vendor: the operator reports the end of a round and the mock derives
the win from its seed, while a push settlement is driven through the admin surface, which is also the only path that
posts callbacks besides autoplay.

Entry point: [`src/main.ts`](src/main.ts). Wiring: [`src/app.ts`](src/app.ts). The variant table lives in
[`src/variants.ts`](src/variants.ts), callback signing in [`src/signatures.ts`](src/signatures.ts), the money scale in
[`src/money.ts`](src/money.ts), and the deterministic game outcome in [`src/providers.ts`](src/providers.ts).

## Run it

Install once with `pnpm install` at the repository root, then start the mock with
`pnpm -F @openora/mock-game-providers dev`. It listens on `127.0.0.1:4310` and prints one JSON log line. A production
build is `pnpm -F @openora/mock-game-providers build` followed by `pnpm -F @openora/mock-game-providers start`.

Configuration comes from the environment; copy the keys in [`.env.example`](.env.example).

| Variable                                        | Default                      | Meaning                                                                                   |
| ----------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------- |
| `MOCK_PROVIDERS_HOST`                           | `127.0.0.1`                  | bind address                                                                              |
| `MOCK_PROVIDERS_PORT`                           | `4310`                       | bind port                                                                                 |
| `MOCK_ADMIN_TOKEN`                              | `dev-admin`                  | `x-admin-token` for the admin surface                                                     |
| `MOCK_OPERATOR_CALLBACK_URL`                    | `http://127.0.0.1:3001/mock` | base URL callbacks are posted to, provider id appended                                    |
| `MOCK_SEED`                                     | `openora-mock`               | seed of every deterministic catalogue and outcome                                         |
| `MOCK_AUTOPLAY`                                 | `false`                      | settle each launch immediately with a deterministic outcome                               |
| `MOCK_CALLBACK_TIMEOUT_MS`                      | `3000`                       | per-attempt callback timeout                                                              |
| `MOCK_CALLBACK_MAX_ATTEMPTS`                    | `5`                          | attempts before a callback is failed; 8100 ms backoff only applies from the sixth attempt |
| `MOCK_MAX_ROUNDS`                               | `50000`                      | sessions, rounds, deliveries and failures kept per store                                  |
| `MOCK_ALLOW_PROD`                               | `false`                      | permit a production boot on a throwaway host                                              |
| `MOCK_STUDIO_A_SECRET` … `MOCK_STUDIO_J_SECRET` | `mock-secret-studio-x`       | operator and callback secret of that variant                                              |

Logs carry the delivery id, the variant, the operation, the attempt count and the outcome. A secret, an
authorization header and a callback body never reach a log line.

## Docker

The image lives in [`Dockerfile`](Dockerfile) and runs the compiled entry point as the `node` user. Its build context is
the repository root, because the image compiles `@openora/core` as a workspace dependency. Build it with
`docker build -f apps/mock-game-providers/Dockerfile -t openora/mock-game-providers:local .` from the repository root.

One command starts the service through [`docker-compose.yml`](docker-compose.yml):
`docker compose -f apps/mock-game-providers/docker-compose.yml up --build`. Compose publishes host port `MOCK_PORT`
(default 4310) to container port 4310, keeps `init: true` for signal handling, and defaults the callback base URL to
`http://host.docker.internal:3001/mock`, which reaches an operator API on the host; `extra_hosts` maps that name on
Linux. That base must expose the operator's callback route; until the route exists, deliveries answer 4xx and are listed
in `/admin/failures` instead of retrying. When the operator API runs as a service of the same compose project, point
`MOCK_OPERATOR_CALLBACK_URL` at its service name instead, or at the receiver container's address in a throwaway test
network. On a network that cannot reach Docker Hub, pass a mirror as the base image:
`--build-arg NODE_IMAGE=<mirror>/library/node:26.13.1-alpine`; the `PNPM_VERSION` build argument pins the package
manager when the default must move.

Inside the container the image binds `MOCK_PROVIDERS_HOST=0.0.0.0`, otherwise a published port is unreachable; the
loopback default above applies to a bare process. The image sets no `NODE_ENV`, because a production boot is refused
unless `MOCK_ALLOW_PROD=true`; pass both when the image deliberately runs with production semantics. Override every
secret through the environment, and stop the stack with `docker compose -f apps/mock-game-providers/docker-compose.yml down`.
The healthcheck probes `/health` on the configured port, so `docker compose ps` reports the service healthy.

## Variants

Each variant has its own paths, operator credential, callback signature, response envelope, pagination and report
format. The full row set is served by `GET /protocol`; `providerName` in every callback equals the variant id and is
accepted by `LedgerProviderNameSchema`.

| Variant  | Paths (catalogue, launch, settle, report)                              | Operator credential               | Callback signature                                                 | Envelope             | Pagination   | Report |
| -------- | ---------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------ | -------------------- | ------------ | ------ |
| studio-a | `/v1/studio-a/games`, `launch`, `rounds/:id/end`, `report`             | `x-api-key`                       | HMAC-SHA256 hex over `${ts}.${body}`, `x-ts`, `x-signature`        | flat                 | limit/offset | JSON   |
| studio-b | `/api/v2/catalogue`, `start`, `settle`, `report`                       | query `key`, query `provider`     | HMAC-SHA256 base64 over body, `x-hub-signature-256`                | flat                 | cursor       | CSV    |
| studio-c | `/:lang/casino/:vendor/games`, `sessions`, `rounds/:id/end`, `reports` | `authorization: Bearer`           | HMAC-SHA256 hex over method, path, `ts` and body, query `sig`      | data/meta            | page         | JSON   |
| studio-d | `/wallet/v3/catalog`, `open`, `finish`, `report`                       | `x-operator-id` plus `x-api-key`  | HMAC-SHA512 hex over body, `x-digest`                              | flat                 | limit/offset | CSV    |
| studio-e | `/games/:vendor/:gameId/list`, `open`, `settle`, `report`              | `authorization: Bearer` JWT HS256 | JWT HS256 with body digest, `x-callback-token`                     | payload/token        | none         | JSON   |
| studio-f | `/seamless/list`, `play`, `finish`, `report`                           | `x-api-key` plus `x-nonce`        | HMAC-SHA1 base64 over nonce, `ts` and body, `x-sig`                | flat                 | cursor       | JSON   |
| studio-g | `/casino/v1/games`, `sessions`, `close`, `report`                      | `x-partner-key`                   | HMAC-SHA256 hex over key-sorted JSON, `x-checksum`                 | flat                 | limit/offset | CSV    |
| studio-h | `/integration/pay/catalogue`, `launch`, `settle`, `report`             | query `apiKey`                    | HMAC-SHA256 hex over `${vendor}.${ts}.${body}`, `x-auth-signature` | flat                 | page         | JSON   |
| studio-i | `/api/games/list`, `open`, `close`, `report`                           | `x-tenant` plus `x-key`           | HMAC-SHA256 hex over body, `signature` field in the body           | data/signature       | cursor       | JSON   |
| studio-j | `/aggregator/:vendorId/catalogue`, `launch`, `settle`, `report`        | `x-aggregator-key`                | HMAC-SHA256 hex over `${vendorId}.${ts}.${body}`, `x-sig`          | flat plus `vendorId` | cursor       | JSON   |

Variant profiles also carry a currency subset of EUR, USD, BTC and ETH (two decimals for fiat, eight for crypto), RTP
between 0.92 and 0.97, 12 to 60 games, a language set and a base delay. Paginated variants default to 20 rows per
request and cap a page at 100. Every amount is a string validated by `MoneyAmountSchema`; a callback payload is
validated against `LedgerV1BetArgsSchema`, `LedgerV1WinArgsSchema` or `LedgerV1ReverseArgsSchema` before it is sent,
so an operator adapter sees exactly the ledger field names.

## Endpoints

| Method and path                                       | Purpose                                                           |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| `GET /health`                                         | liveness, provider count, session and round counters              |
| `GET /protocol`                                       | the ten variant rows and the fault flag names                     |
| `GET /openapi.json`                                   | OpenAPI document covering the operator, admin and discovery paths |
| `GET /play`                                           | JSON session view for the play URL returned by a launch           |
| admin `GET /admin/providers`                          | variants, paths and current faults                                |
| admin `GET /admin/state`                              | counters, store sizes, pending deliveries                         |
| admin `GET /admin/failures`                           | failed and rejected deliveries                                    |
| admin `GET /admin/callbacks`                          | recent deliveries with attempts and outcome                       |
| admin `POST /admin/providers/:id/faults`              | merge fault flags for one variant                                 |
| admin `DELETE` same path                              | reset the faults of one variant                                   |
| admin `POST /admin/providers/:id/reset`               | reset the faults of one variant through the provider reset route  |
| admin `POST /admin/faults/reset`                      | reset every fault                                                 |
| admin `POST /admin/reset`                             | clear sessions, rounds, deliveries and faults                     |
| admin `POST /admin/providers/:id/sessions/:token/bet` | push a bet callback for the session                               |
| admin `POST` same path with `win`                     | push a win callback, `isFinal` defaults to true                   |
| admin `POST` same path with `rollback`                | push a reverse callback against the bet reference                 |
| admin `POST` same path with `close`                   | close the round without a callback                                |

Admin calls need `x-admin-token`; a missing or wrong token answers 401 with a generic body. Operator calls answer 401
on a rejected credential, 404 on a provider scope mismatch, 409 on a conflicting round, 410 on an expired session, 422
on a rejected currency or an over-precise amount, and 503 while a failure fault is on. No error body repeats a
credential.

## Settlement

A launch accepts an optional `amount` stake, parsed at the currency scale. The core `GAME_ADAPTER.launchGame` port does
not carry a stake, so an operator that launches through the adapter gets the supplier default stake of one currency
unit; an operator calling the mock directly may pass `amount` and every later deterministic outcome uses that stake.

A pull settlement (`POST` on the variant settle path) takes an optional `amount`. Without it the mock computes the win
from its seed, the variant RTP and the recorded stake, and returns it in the response envelope. With it, the reported
amount must equal that deterministic win or the request answers 409 `roundMismatch`. A pull settlement is always final:
`isFinal` defaults to true and an explicit false answers 422 `invalidPayload`. A completed pull posts no callback at
all, because callbacks are push traffic: only the admin bet, win and rollback drives and `MOCK_AUTOPLAY` post them.
Repeating a settlement returns the recorded result and posts nothing again. Once a push drive recorded a win on a
round, a pull settlement without `amount` replays that recorded result, and one with `amount` must equal it; a pull
settlement on a round an admin closed without a win answers 409 `roundClosed`.

## Faults

`latencyMs` delays an operator response; `failCatalogue`, `failLaunch`, `failEnd` and `failReport` answer 503;
`badSignature` corrupts the signature material of a delivery; `duplicateCallback` posts the same callback twice;
`callbackTimeout` retires each attempt as a timeout without opening the socket, which is how a simulated outage looks
to the operator; `outOfOrder` pushes the win before the bet; `staleToken` issues an already expired session;
`rejectCurrency` refuses every currency; `badAmountPrecision` truncates instead of rejecting an over-precise amount. A
delivery retries on a 5xx, a timeout or a network error with 100, 300, 900, 2700 and 8100 millisecond backoff (the
8100 step needs at least six attempts), and is not retried on a 4xx. A launch, a settlement and an admin drive are
idempotent on the external round id and the operation type, so a replay returns the recorded result and posts nothing
again.

## Tests

`pnpm -F @openora/mock-game-providers test:unit` runs the four suites in [`src/__tests__`](src/__tests__). They cover
the ten signature schemes in both directions, the money scale and the deterministic outcome, the round state machine
and its idempotency, the callback retry, timeout, refused-connection, duplicate, order, broken-signature and 4xx
matrix, the production boot guard and the bounded stores, and an in-process end-to-end pass over the ten variants in
which pull settlements are supplier computed and every push callback is checked by an independent reference verifier
and by the ledger argument schemas. No test needs Postgres, Redis or Docker.

| File                                                           | Covers                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`signatures.test.ts`](src/__tests__/signatures.test.ts)       | ten schemes, tamper, wrong key, stale timestamp, replay                      |
| [`rounds.test.ts`](src/__tests__/rounds.test.ts)               | money scale, determinism, state machine, reports, eviction, production guard |
| [`callbacks.test.ts`](src/__tests__/callbacks.test.ts)         | retry and fault matrix, slow receiver, refused connection                    |
| [`providers.e2e.test.ts`](src/__tests__/providers.e2e.test.ts) | ten variant round trips, push callbacks, discovery, admin                    |
