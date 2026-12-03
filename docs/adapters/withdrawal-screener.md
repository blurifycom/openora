# Withdrawal Screener

## Interface

Source of truth: [`packages/core/src/contracts/adapters/withdrawal-screener.ts`](../../packages/core/src/contracts/adapters/withdrawal-screener.ts) - `WithdrawalScreener`, `WithdrawalScreeningInputSchema`, `WithdrawalScreeningResultSchema` and the `WITHDRAWAL_SCREENER` token.

An optional port that lets a consumer add its own answer to the withdrawal screening verdict (ADR-0059, ADR-0068), typically from an external address-screening provider. Core names **no vendor** and ships no binding. Unbound, a withdrawal is screened on the review amount threshold only.

## When it runs

The tag module calls `screen` from `TagEvaluationService.onWithdrawalRequested`, once per delivery of `wallet.withdrawal.requested`, after the amount check and before the transaction that emits the verdict. The input is the withdrawal as the wallet recorded it: the user and player, the transaction id, the amount and currency, the rail, and the network, destination address and destination tag, each null when the withdrawal has none.

## The answer

`screen` returns whether this withdrawal needs a person. The wallet puts a withdrawal the screener holds `on_hold`, with the reason on the transaction and a system `wallet.withdrawal.held` audit row, whatever the auto-withdrawal config says, including a config that has dropped the review flag from its exclusions. A later verdict for it changes nothing, and staff approve or reject it from the queue as usual. No player tag is assigned: the hold belongs to the withdrawal.

The answer carries no reason. Store the provider's reason, score and reference on your side, keyed by the transaction id, and show it in your own review tooling.

## Failure and redelivery

- A throw, or an answer that does not match the result schema, emits no verdict. The event is redelivered and, after five deliveries, dead-lettered, and the withdrawal waits for a person. It is never auto-approved.
- Each redelivery calls `screen` again, and the first verdict the wallet sees wins. Make it idempotent per transaction id: reuse the first stored answer instead of asking the provider twice, or a redelivery that clears can pay out a withdrawal a later answer would hold.
- A slow provider holds the tag module's handler. Put your own timeout on the provider call and answer that the withdrawal needs a person when it expires, rather than throwing; a throw costs up to five provider calls and a dead letter for the same outcome.
- Bind a screener only once every wallet and tag process runs the release that added this port. An older wallet ignores the screener's answer, and a withdrawal requested by a wallet older than the rail field is held for a person without calling the screener.

## Bind a screener (consumer overlay)

An overlay plugin calls `ctx.provide(WITHDRAWAL_SCREENER, ...)` in its `register`. The tag module declares the port in `controlPorts`, so under `SERVICE_MANIFEST` a process that selects the tag module (not `tag:no-routes`, which consumes no event) refuses to boot while the port is unbound and the plugin list has the overlay; add the overlay to that manifest, or make it an infra overlay, which every process loads.

## Reporting a high-risk transfer

A screening result outside the withdrawal flow, such as a deposit the provider flags, reaches the player through the `compliance.aml.high_risk_detected` event, emitted through the outbox inside your own transaction. The tag module assigns the high-risk tag with the result in the assignment metadata, whatever the high-risk rule's switch, and the audit module records the event. The player, the decimal score and the category are required keys, null when unknown. A repeat while the tag is active keeps the first result; after an admin removes the tag, the next event assigns it again. An event whose user has no player, or whose player is not that user's, is redelivered and dead-lettered. The payload is defined in `packages/core/src/contracts/schemas/events.ts`.
