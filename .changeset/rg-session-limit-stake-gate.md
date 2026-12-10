---
'@openora/core': minor
---

A player's session time limit now refuses a new stake once the minutes since their latest active sign-in reach it, on every product. Signing in again starts a new session. The refusal keeps the existing shape: reason `wager_limit_exceeded` with `data.limitType: 'session'`, `data.period: 'session'`, the limit and elapsed time in whole minutes and `currency: null`. The `compliance.rg_limits.changed` snapshot gains an optional `session` field, projected by the wallet into the new `ledger_session_limit` table. Existing session limits bind once compliance's boot backfill or the next `rg-monitor` tick projects them. See ADR-0070.
