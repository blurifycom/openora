# Swap Adapter

The seam to a desk that exchanges one wallet balance for another. Core owns the debit, the credit
and the refund; the desk owns the price and the fill.

Contract: [`packages/core/src/contracts/adapters/swap.ts`](../../packages/core/src/contracts/adapters/swap.ts).
Read it for the exact method names and shapes. This file covers how a binding has to behave.

## What a binding must guarantee

- **Record the `idempotencyKey` with the fill.** `execute` receives the id of the debit row. It is
  the only value that ties one fill to one debit: a `quoteId` can appear on two debits, of which at
  most one was filled. Store it in the same transaction as the fill.
- **Throw or answer `failed` only when nothing was filled.** Core refunds the debit at once on
  either.
- **Always send `toAmount` with a completed fill.** Core refuses to credit a fill without one.

## Finishing an interrupted swap

A process can stop after the desk filled and before core credited the player. `findExecution` is
how reconciliation learns what happened. It is optional: without it every interrupted swap stays a
`stuck_swap` finding for staff.

- Answer `completed` only for a fill recorded under this `idempotencyKey`, with the amount that was
  filled. A fill found by quote alone may belong to another debit, and crediting it pays twice.
- Answer `failed` only when this debit was not filled **and never will be**. A missing record is not
  enough while the desk could still accept the request: check that the quote has expired, or void
  it, first. Core refunds on this answer.
- Answer `unresolved` for anything else, including a record too old to carry the
  `idempotencyKey`. Staff then decide.
- Bound the lookup with a timeout. A cycle asks about its stuck swaps one after another.
