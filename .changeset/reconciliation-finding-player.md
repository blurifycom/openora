---
'@openora/core': minor
---

Each item of the admin reconciliation list (`wallet.reconciliation.list`) now carries `playerId`: the player who owns the wallet of the finding's transaction, otherwise the single owner of the issued deposit address matching the finding's address, tag and network (the rule deposit crediting uses), otherwise `null`. A consumer that binds its own `IDENTITY_READER` must implement `getPlayerIdsByUserIds` for the reconciliation list; without it the list answers an internal error once a finding on the page has an owner, and the wallet warns at boot.
