# OSS core part of a deliver run

When part of a `deliver` ticket can only live in `@openora/*` core, deliver ships it as a paired change by "Changing OSS core" in the `oss-boundaries` rule: the OSS half in a worktree of `{{ossDir}}` on the ticket branch's name, this repo's half on top of it.

## When the plan has a Core-only section

- The fix requires changing a contract, schema, service, router, or platform seam in `@openora/*`, and an overlay plugin, adapter swap, UI provider override or config change genuinely cannot express the behavior.
- Default bias: extend from the outside first. Without a clear core-only reason in the plan, build it from the outside.
- The Core-only section carries the genericity answer: why it cannot live here and why another operator would want it. Missing: rework the plan once, then a blocker.

## Small fix or real core work

- **Small fix** (an export, a field, a few lines, nothing the OSS reviewers need to see): the implementer makes it in the worktree from `pnpm oss:worktree <branch>`, runs `pnpm -C <worktree> verify` and the review in step 3 of "Changing OSS core", then commits and opens the OSS draft PR per `<worktree>/docs/standards/skills/delivery.md`.
- **Real core work** (a new module or feature, a contract or schema change, anything that needs the OSS reviewers): run `pnpm oss:session <branch> "<brief>"` with the ticket branch's name, headless, as a background command. Never `--iterm2` in a deliver run. The brief states the core behavior wanted in generic terms and the genericity answer: no operator name, no ticket text, no internal URL.

## Wait for the OSS PR

- The headless run ends on the session's final reply: the OSS PR url, the branch, what changed and what this repo must do. A non-zero exit, or a reply without a PR url, is a blocker: report it with the printed `session: <id>` and stop that slice. A killed run resumes on the next `oss:session` call with the same branch; a stored session claude no longer finds needs `--fresh`.
- Answer a question in the reply from the plan or ask the person; the answer goes back through `pnpm oss:session <branch> "<answer>"`, which resumes the same session.
- Keep delivering the slices that do not depend on core meanwhile.

## Build on it

- `pnpm oss:worktree <branch> --link` builds the worktree and points `pnpm link:oss` at it, before the implementer starts the slices that depend on core. After any further core edit, `pnpm -C <worktree> build` again.
- The OSS PR url goes into the MR description as its dependency, through `deliver`, never into the ticket: the ticket is read by people outside the team. The OSS PR never links back.
- The MR stays a draft until the OSS PR merges and this repo bumps the consumed `@openora/*` version; then `pnpm link:oss` restores the main checkout link and `pnpm oss:worktree <branch> --remove` cleans up.
