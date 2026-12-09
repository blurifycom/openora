---
'@openora/core': minor
---

`PublicOffer` and `PlayerOffer` (the player offer list, the public offer list and the opt-in response) now carry `expiryDays`, the days a bonus lasts once it is credited or activated, and `maxBet`, `maxBetRate`, `maxBetFloor` and `maxBetCeiling` as decimal strings, `null` when the offer does not set that term. Amounts are in the offer's `currency`, unconverted on an all-currencies offer, the same as `minDeposit`. Additive, no migration.
