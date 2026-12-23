# Stress tests

Local load tests for the monolith: a real server from the built `@openora/core`, a Postgres database with production-like volume, a throwaway Redis, and k6 players. Private package, never published. It refuses any database or server that is not on the loopback address.

## What it needs

Docker, and `k6` on the path. Build `@openora/core` and `@openora/testing` first: the server runs the built output, so a change in core is measured only after a new build.

## How to run it

Run the scripts of `packages/stress/package.json` in this order.

| Script                            | What it does                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stress:up`                       | Starts the Postgres container on port 5436.                                                                                                                     |
| `stress:prepare`                  | Builds a template database: players with sessions, games, rounds, ledger rows, events and notifications. Takes about three minutes at full size.                |
| `stress:run <label> [profile...]` | Copies the template to a new database, starts the server, runs the profiles, checks the money invariants, writes `output/<label>.json` and `output/<label>.md`. |
| `stress:compare <before> <after>` | Prints the change between two labels.                                                                                                                           |

Volume comes from the `STRESS_*` variables in `src/config.ts`. Load comes from `DURATION`, `VUS`, `BET_RATE` and `READ_RATE`. Set `STRESS_CPU_PROFILE=1` to record a CPU profile, then rank it with `src/cpu-profile.ts`.

## Profiles

| Profile        | Question it answers                                          |
| -------------- | ------------------------------------------------------------ |
| `bets`         | How many rounds one process can start and settle.            |
| `hot`          | What happens when many requests hit one wallet at once.      |
| `mixed`        | How reads and bets behave together at a steady arrival rate. |
| `routes-sweep` | Which single route is slow at this volume.                   |

## Reading a report

- A run fails with exit code 1 when any request fails, or when any invariant in `src/invariants.ts` finds a row: a wallet balance that differs from the ledger, a negative balance, a round without exactly one bet or paid more than once, a race standing that differs from its rounds, an event left unpublished.
- The ledger check knows only the transactions these profiles create: deposits, cash bets and wins. A profile with bonus money or withdrawals needs a wider check.
- Throughput moves with whatever else the machine is doing. Compare CPU and statements per request first, and run the labels in alternating order.
- Nothing drops the databases it creates. Remove the `oo-stress-pg` container to free the space.
