# Git and delivery

Read this before a commit, PR, or branch operation.

- Conventional commits, enforced by commitlint (husky locally, CI on the PR/MR title): `feat`, `fix`, `refactor`, `chore`,
  `docs`, `test`, `ci`, `perf`. E.g. `feat(wallet): atomic debit command port`.
- Subject starts lowercase, acronyms included (`feat(pam): kyc status filter`). This applies to
  the PR title too - squash merges derive the commit message from it.
- One ticket = one PR, however big: a story shipped by its own key is one PR for its whole
  scope, a sub-task shipped by its own key is one PR for that sub-task. Never split a ticket into
  several PRs by size; splitting is a person's call, made by creating sub-tasks. Stage files explicitly; never `git add -A` when foreign changes are in
  the tree.
- Green before review: `pnpm verify` on the committed tree. It is the full gate and records the
  verified commit; the `guard-mr` hook blocks opening the PR/MR without it.
- Reviewed before it leaves the machine: an agent runs `ship`, or the `review` skill until
  APPROVED, before every push, including a branch already in review and a push after a rebase or
  a pipeline fix. The `guard-review` hook blocks a push or a new PR/MR until a review approved
  that exact HEAD; a promotion from a shared branch, a branch delete, and a tag push pass.
- On GitHub, a PR that builds on another ticket's feature branch goes up as a native stacked PR with
  `gh stack` (`init`, `add`, `submit`, `sync`); the `guard-stack` hook blocks a plain PR based on
  a feature branch. Each layer is reviewed on its own. A PR that needs another ticket released, not just merged, waits until the deploy marker in `docs/agents/forge.md` shows that ticket's merge commit.
- A PR/MR opens as a draft and is marked ready for review once its pipeline on the last commit
  is green; a red one stays a draft. For a stack that means `gh stack submit --auto` (new layers
  open as drafts; never `--open`), then `gh pr ready <n>` per layer as its pipeline goes green.
- The merge bot merges. `guard-review` denies an agent's `gh pr merge`, `gh stack merge`,
  `glab mr merge` and any push to a shared branch; a person who has to do one runs it from their
  own terminal. A person who wants agents to merge sets `AGENT_MAY_MERGE=1` in the `env` of their
  `.claude/settings.local.json`; the push rule stays.
- Branch off `dev`; never commit directly to a shared branch; never push without an explicit
  per-action "yes push", except the ticket branch `/ship` opens its MR from.
- A forge that rejects branch names on push gets its rule as `branchPattern` (a regex) in
  `.rulesync/sync.json`; `guard-branch` then denies creating a branch with any other name
  (`branch`, `branch -m`, `checkout -b`, `switch -c`, `--orphan`, `worktree add`, which names a
  new branch after the folder when `-b` is left out), so a bad name fails before the branch
  exists, not at push. After `git worktree add` it copies the untracked files `.worktreeinclude`
  matches (gitignore syntax) from the main checkout into the new worktree when they are missing.
- PR description is a review pack: the ticket key, then the same 14 slots in order (at most three text bullets per slot, only the critical ones a reviewer needs to approve; diagrams, the slot 12 table and an N/A line do not count), `N/A: <reason>` where one does not apply (the `create-pr` skill lists them). No secrets,
  internal hostnames, or PII - it is the public record.
