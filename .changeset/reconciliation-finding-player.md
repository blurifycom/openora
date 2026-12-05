---
'@openora/core': minor
---

Each item of the admin reconciliation list (`wallet.reconciliation.list`) now carries `playerId`: the player who owns the wallet of the finding's transaction, otherwise the single owner of the issued deposit address matching the finding's address, tag and network (the rule deposit crediting uses), otherwise `null`.
