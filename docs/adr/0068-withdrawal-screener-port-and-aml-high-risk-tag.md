# ADR-0068: Withdrawal screener port and the AML high-risk tag

**Date**: 2026-12-03
**Status**: Accepted
**Amends**: [ADR-0059](./0059-withdrawal-saga-screening-verdict.md) (the screening verdict).

**Superseded in part by [ADR-0071](./0071-typed-service-placement.md) (2026-12-07)**: a control without `boundBy` is checked in a process that selects a service, which loads the last plugin binding the port.

**Update (2026-12-10)**: the screener is called from a `tag.withdrawal-screening` job
(`TagEvaluationService.screenRequestedWithdrawal`), not inline in the event handler, and the job
emits the verdict. A throw or an invalid answer still emits no verdict: the job is retried, then
dead-lettered, and the withdrawal waits for a person. A job that runs in a process with no
screener bound fails the same way instead of answering clear.

## Context

ADR-0059 screens a withdrawal on one fact core owns: its amount against the review threshold. An
operator that screens destination addresses with an external address-screening provider has no
way to add that answer to the verdict before the wallet acts on it. Adding it after the verdict
would race auto-approval.

The same operators need a high-risk transfer result to reach the player's record. The daily
`high_risk` resweep removed every assignment that did not record an amount breach, so a tag
assigned for any other reason was stripped the next night.

## Decision

**An optional `WITHDRAWAL_SCREENER` port contributes to the verdict.** The tag module declares it
in `controlPorts`, routes-only and naming no binder, and calls it in
`TagEvaluationService.onWithdrawalRequested` before the verdict transaction. The request event carries the rail, network, destination address and tag, so the tag
module never reads wallet tables. The port answers `reviewRequired` alone. Unbound, screening is
ADR-0059's. A control may now omit `boundBy`: a `SERVICE_MANIFEST` boot then refuses to start
while the port is unbound and any plugin in the list binds it.

**A screener hold puts the withdrawal on hold.** The verdict gains `screenerReviewRequired`, and
`reviewRequired` also becomes true when it is. The wallet moves a pending withdrawal the screener
held to `on_hold`, with a system `wallet.withdrawal.held` audit row and the reason, before any
config gate. A later verdict finds no pending row, so neither a redelivery nor a contradicting
verdict can pay it out, whatever `excludeRiskFlags` says. A verdict
without the field is not auto-approved. No tag is assigned: the hold belongs to the withdrawal.

**The screener fails closed.** A throw or an invalid answer emits no verdict. The event is
redelivered, then dead-lettered, and the withdrawal waits for a person. A requested event from a
wallet older than the rail field, met while a screener is bound, is held without calling it.

**`compliance.aml.high_risk_detected` tags the player.** A consumer emits it with the user, the
provider's reference, the source, and the player, decimal score and category, each null when
unknown. The
tag module assigns `high_risk` whatever the rule's switch, with the result in the assignment
metadata. A first assignment writes `tag.player.assigned`. An active tag absorbs a repeat, keeping
the first result and adding it only to an assignment that had none. An admin-removed tag is
assigned again by the next event. An event whose player is unknown, or not its user's, throws and
is dead-lettered. The audit module records the event itself.

**The resweep removes only what the count rule assigned.** It skips any assignment whose metadata
records an amount breach or an AML result. A count breach merged into an assignment made without
metadata no longer makes it count-only.

## Consequences

- A screener runs once per delivery, up to five times for a failing one. It must be idempotent per
  transaction and should answer `reviewRequired: true` on its own timeout rather than throw.
- A screener that throws also delays the `withdrawal_review` tag the amount check would assign.
- `wallet.withdrawal.requested` is version 3 and `tag.withdrawal.screened` version 2, both
  additions optional. Bind a screener and emit the AML event only once every wallet and tag
  process runs this release: an older wallet ignores `screenerReviewRequired`, and an older tag
  module drops `amlScreening` from the metadata it rewrites. Verdicts emitted before then carry no
  screener field and wait for a person.
- The first verdict wins. A screener that answers differently on a redelivery can clear a
  withdrawal it would later hold, so it must reuse its first answer per transaction.
- A duplicate-device or high-risk-country signal that meets an active count-only `high_risk` tag
  records nothing, so the resweep can still remove that tag.
