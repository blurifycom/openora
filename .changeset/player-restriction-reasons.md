---
'@openora/core': minor
---

Let a player see why money out or sign-in is refused. A sign-in refused during a cooling-off
period now carries `data.rgBlockKind: 'cooling_off'` and `data.rgBlockedUntil` (an ISO timestamp)
beside `data.code: 'RG_BLOCKED'` on email, 2FA, email-OTP and phone-OTP sign-in (social sign-in
still answers `account_restricted` without them); a self-exclusion keeps
the bare `RG_BLOCKED` payload. New `GET /wallet/withdrawal-availability` answers the signed-in
player with `open`, `locked` (a withdrawal lock tag is active) or `verification_required` (an
open verification request while withdrawals are gated on KYC), and nothing else about the
restriction. It is a notice, not a promise: `open` does not rule out a later refusal. The
withdrawal routes refuse exactly as before.
