# Correctness

- [ ] Each changed behaviour traced with concrete inputs: the happy path and a hostile one (empty, `0`, error, unauthorized, repeat call). The outcome matches the acceptance criteria.
- [ ] Called APIs behave as the code assumes: open the callee; watch falsy against nullish, off-by-default options, unawaited promises, swallowed rejections.
- [ ] A throw before or after each write leaves consistent state, and no debit or hold without its reversal.
- [ ] Two concurrent requests cannot both pass a read-check-write and break the invariant.
- [ ] Cache, event and outbox side effects cover every mutation the change introduces.
- [ ] No N+1; database fan-out over a query result goes through `mapConcurrent`; lists paginate; no hot table filtered in memory.
