# Money and responsible gambling

Read the operator's jurisdiction and licence from the repo's rules in `.claude/rules/` first, then `docs/standards/errors.md`, the sealed tokens in `@openora/core/compliance` and the `AUDIT_WRITER` port. A finding here is never dropped or deferred: it is fixed or it goes to the user.

- [ ] Balances change only through the platform ledger writer and wallet commands; wagering and game outcomes only through their sealed engines.
- [ ] Self-excluded, cooled-off and limit-reached players are refused on the server on every play, deposit, bonus and marketing path.
- [ ] Money mutations are idempotent through a database constraint or guard row inside the transaction.
- [ ] Debit and credit commit together; no read-modify-write race allows a double spend or a negative balance.
- [ ] Amounts are exact decimals: `numeric` in the database, decimal string plus currency on the wire, no float arithmetic.
- [ ] No client-supplied amount or balance trusted without server recomputation.
- [ ] A limit, exclusion or KYC check runs inside the transaction and lock that moves the money, and fails closed.
- [ ] Player-state mutations write an audit record; audit rows are never updated or deleted; money, compliance and RG events use `emitInTransaction`.
- [ ] A limit increase waits for the cooling period, a decrease applies at once, and no overlay path sets limits directly.
- [ ] Deposit, withdrawal and play gates check age and KYC status on the server; a new route reaching money or games is gated like its siblings.
- [ ] Geo and jurisdiction rules come from config or the platform deny list, never a hardcoded country list in overlay code.
- [ ] Rounding follows the platform helper.
- [ ] No PII copied into an overlay table outside the platform's export and erasure workflow.
- [ ] No notification, chat promo or campaign re-engages a self-excluded or cooled-off player.
- [ ] AML and SAR records are append-only.
- [ ] Every audit record holds who, what, before and after.
