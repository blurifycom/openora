---
'@openora/core': minor
---

The player support history says why a section is unavailable: `tickets` and `chats` carry a `reason` (`unauthorized`, `rate_limited`, `timeout`, `unavailable`, `not_found`, `bad_response` or `unexpected`), `null` when the section is not unavailable. The cached history key moves to `v3`.
