# Withdrawal Screener

## Interface

Source of truth: [`packages/core/src/contracts/adapters/withdrawal-screener.ts`](../../packages/core/src/contracts/adapters/withdrawal-screener.ts) - `WithdrawalScreener`, `WithdrawalScreeningInputSchema`, `WithdrawalScreeningResultSchema` and the `WITHDRAWAL_SCREENER` token.

An optional port that lets a consumer add its own answer to the withdrawal screening verdict (ADR-0059, ADR-0068), typically from an external address-screening provider. Core names **no vendor** and ships no binding. Unbound, a withdrawal is screened on the review amount threshold only.

## When it runs

The tag module's handler for `wallet.withdrawal.requested` checks the amount and commits `withdrawal_review` when it is due. With a screener bound, it then enqueues one `tag.withdrawal-screening` job keyed by the transaction id; the job calls `screen` from `TagEvaluationService.screenRequestedWithdrawal` and then emits the verdict. Unbound, the handler emits the verdict itself and no job is enqueued. Each process that consumes the queue runs up to `WITHDRAWAL_SCREENING_CONCURRENCY` (in the tag module's `plugin.ts`) screenings at once, so a slow call delays other withdrawals only once every slot is taken. The player's review tag commits before the job is enqueued, so a later withdrawal of the same player that is screened first still sees it. Under `JOB_WORKERS`, keep the queue consumed by a process that loads the screener overlay, or no withdrawal gets a verdict. A job that runs in a process with no screener bound fails and is retried, never answered as clear. The input is the withdrawal as the wallet recorded it: the user and player, the transaction id, the amount and currency, the rail, and the network, destination address and destination tag, each null when the withdrawal has none.

## The answer

`screen` returns whether this withdrawal needs a person. The wallet puts a withdrawal the screener holds `on_hold`, with the reason on the transaction and a system `wallet.withdrawal.held` audit row, whatever the auto-withdrawal config says, including a config that has dropped the review flag from its exclusions. A later verdict for it changes nothing, and staff approve or reject it from the queue as usual. No player tag is assigned: the hold belongs to the withdrawal.

The answer carries no reason. Store the provider's reason, score and reference on your side, keyed by the transaction id, and show it in your own review tooling.

## Failure and redelivery

- A throw, or an answer that does not match the result schema, emits no verdict. The job is retried with backoff for a few minutes (`WITHDRAWAL_SCREENING_RETRY` in `packages/core/src/pam/tag/service/evaluation/on-withdrawal-requested.ts`), then dead-lettered with the error log `withdrawal screening exhausted retries`. The withdrawal waits for a person and is never auto-approved. A `withdrawal_review` tag that was due stays assigned. Alert on that log line: reconciliation's dead-letter count covers the event streams, not this queue, and it reports a withdrawal stuck in request after 24 hours only where wallet reconciliation is configured.
- A dead-lettered screening is resolved by a person from the withdrawal queue. Replaying the requested event does not screen it again while the queue still keeps the failed job under that transaction id.
- Each retry calls `screen` again, and so can a job run twice after its verdict committed, such as a worker killed before the job was marked done. Make `screen` idempotent per transaction id: reuse the first stored answer instead of asking the provider twice, so a second verdict never contradicts the first.
- A slow provider holds one screening slot for as long as it takes, and a burst of withdrawals sends that many calls at once to the provider. Put your own timeout on the provider call and answer that the withdrawal needs a person when it expires, rather than throwing; a throw costs a provider call per attempt and a dead letter for the same outcome.
- Bind a screener only once every wallet and tag process runs the release that added this port. An older wallet ignores the screener's answer, and a withdrawal requested by a wallet older than the rail field is held for a person without calling the screener.

## Bind a screener (consumer overlay)

An overlay plugin calls `ctx.provide(WITHDRAWAL_SCREENER, ...)` in its `register`. The tag module declares the port in `controlPorts`, so a selected service that loads the tag module also loads the overlay that binds it, routeless when the overlay's home is another service (ADR-0071), and refuses to boot if the port is still unbound while the plugin list has the overlay. An infra overlay loads in every service.

## Reporting a high-risk transfer

A screening result outside the withdrawal flow, such as a deposit the provider flags, reaches the player through the `compliance.aml.high_risk_detected` event, emitted through the outbox inside your own transaction. The tag module assigns the high-risk tag with the result in the assignment metadata, whatever the high-risk rule's switch, and the audit module records the event. The player, the decimal score and the category are required keys, null when unknown. A repeat while the tag is active keeps the first result; after an admin removes the tag, the next event assigns it again. An event whose user has no player, or whose player is not that user's, is redelivered and dead-lettered. The payload is defined in `packages/core/src/contracts/schemas/events/compliance.ts`.
