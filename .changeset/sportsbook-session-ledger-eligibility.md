---
'@openora/core': patch
---

Sportsbook sessions read play eligibility from the ledger projection, like sportsbook stakes, instead of the identity tables: opening a session, the provider session lookup and the ineligible-session sweep no longer read or lock the player row, so a money process limited to money tables can open a session. A player without a projection row is refused. A stale projection answers 503 on session open and `session_invalid` on the provider session lookup; the ineligible sweep still revokes every refused player before it fails the pass.
