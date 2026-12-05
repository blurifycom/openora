---
'@openora/core': minor
---

Each item of the admin reconciliation list (`wallet.reconciliation.list`) now carries `playerId`: the player whose wallet holds the finding's transaction, else the one player the finding's deposit address was issued to, else `null` when there is no owner or the address is shared.
