# Git and delivery

Detail for the delivery lines in `conventions`. Read this before committing, opening a PR, or writing a commit message.

- **Conventional commits, enforced** (commitlint on commit + CI). Types: `feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `ci`, `perf`. The scope is a workspace-derived `scope-enum` (module dirs, apps, plus `ci`/`deps`/`rules`/`repo`/`tooling`); an unlisted scope fails - check with `pnpm commitlint --from HEAD~1` or omit the scope. `feat(wallet): atomic debit command port`
- **Subject must start lowercase** (`subject-case`), acronyms included - write `feat(pam): kyc status filter`, not `KYC`. This applies to the **PR title too**: squash-merge derives the `dev` commit message from the PR title, which local commit hooks never lint - an uppercase title lands a failing commit on `dev`.
- **One ticket = one PR, however big.** Never split a ticket by size; splitting is a person's call, made by creating sub-tasks. Stage files explicitly; never `git add -A` with foreign changes in the tree.
- **No changeset in a feature or fix PR.** Do not run `pnpm changeset` or add `.changeset/*.md` alongside code. Changesets are written in their own PR once the work has landed and the release is being prepared, so the bump and summary describe the final state, not every iteration.
- **Green before review:** `pnpm verify` passes; `pnpm regen` after any contract/schema change.
- **Branch off `dev`; never commit directly to `dev`/`stage`.** Releases are tagged from `dev` per `docs/standards/versioning.md`; there is no stage branch to promote through. Never push without an explicit per-action confirmation, except the branch `/deliver` opens its PR from.
- **PR description** follows `docs/standards/pr-description.md`: the bare ticket key or `Closes #<issue>`, the five always sections of `.github/pull_request_template.md`, and only the triggered sections that `pnpm pr:classify` lists. Never an `N/A` heading. Take the template from freshly fetched `origin/dev`, never from the branch checkout.
- **No CI checklist or test count in the description.** "typecheck clean", "159/159 passing", "pipeline green" or a list of added test files is noise a reviewer can see for themselves. Only write down what CI cannot show: the hostile cases tried, a sandbox call against a vendor, a data migration run by hand.
- **No sensitive/internal data in titles, descriptions, or commits** - they are the public record. Bare ticket key (`ABC-45`), never the URL; no internal links, hostnames, secrets, PII. When in doubt, leave it out.
