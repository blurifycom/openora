# Money and responsible gambling

Read `docs/standards/money.md`, `docs/standards/compliance.md` and `docs/standards/audit.md` first. A finding here is never dropped or deferred: it is fixed or it goes to the user.

- [ ] Balances change only through the platform ledger writer and wallet commands; wagering and game outcomes only through their sealed engines.
- [ ] Self-excluded, cooled-off and limit-reached players are refused on the server on every play, deposit, bonus and marketing path.
- [ ] Money mutations are idempotent through a database constraint or guard row inside the transaction.
- [ ] Debit and credit commit together; no read-modify-write race allows a double spend or a negative balance.
- [ ] Amounts are exact decimals: `numeric` in the database, decimal string plus currency on the wire, no float arithmetic.
- [ ] No client-supplied amount or balance trusted without server recomputation.
- [ ] A limit, exclusion or KYC check runs inside the transaction and lock that moves the money, and fails closed.
- [ ] Player-state mutations write an audit record; audit rows are never updated or deleted; money, compliance and RG events use `emitInTransaction`.
