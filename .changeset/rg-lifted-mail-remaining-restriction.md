---
'@openora/core': patch
---

`rgCoolingOffLifted` and `rgSelfExclusionLifted` mails are only delivered once nothing else stops the player from playing. While a self-exclusion, cooling-off, suspension, closure or ban is still in force at delivery time the mail is skipped, and without a `PLAY_ELIGIBILITY` port it is never sent.
