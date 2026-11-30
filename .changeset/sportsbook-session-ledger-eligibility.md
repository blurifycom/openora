---
'@openora/core': patch
---

Sportsbook sessions read play eligibility from the ledger projection, like sportsbook stakes, instead of the identity tables: opening a session, the provider session lookup and the ineligible-session sweep no longer read or lock the player row, so a money process limited to money tables can open a session. A player without a projection row is refused.
