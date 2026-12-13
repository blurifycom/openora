# Cleanup

Only what the diff added. Report it; the implementer applies it.

- [ ] No code comment anywhere, JSDoc, `TODO`, `FIXME` and commented-out code included; only the directives `docs/standards/comments.md` lists. A comment explaining a workaround is an unfixed root cause.
- [ ] No dead export, helper, type or constant (prove with `git grep -w`; the published surface of `packages/core/package.json` is not dead).
- [ ] No abstraction with one caller, factory with one product, config key with one value, or parameter every caller passes the same.
- [ ] No fix that patches one call site, retries, sleeps, casts or swallows an error instead of fixing the shared cause.
- [ ] A cleanup never removes validation, authz, audit writes or error handling, never weakens a test, and never edits generated files or `packages/core/src/compliance/sealed.ts`; behaviour stays the same.
- [ ] No doc with a code block; no duplicate of an existing helper.
