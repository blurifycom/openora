# Releasing

For maintainers. Contributors only need [CONTRIBUTING.md](./CONTRIBUTING.md).

## Branch model

| Branch                       | Purpose                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `dev`                        | Shared integration branch - the source of truth. Keep it green; pull requests land here. |
| `stage`                      | Pre-prod / release-candidate. Promoted from `dev`; stable releases are cut here.         |
| `feat/*`, `fix/*`, `chore/*` | Short-lived topic branches. Branch off `dev`, open a pull request back into `dev`.       |

Flow: `feat/*` -> pull request -> `dev` (publishes `canary`) -> promote to `stage` -> tag `vX.Y.Z-rc.N` for a
release candidate (`rc`), `vX.Y.Z` for stable (`latest`).
CI (`.github/workflows/ci.yml`) runs `verify` on every pull request and on
pushes to `dev`.

## Publishing `@openora/*` to npm

Stable and rc versions are driven by [Changesets](https://github.com/changesets/changesets) - you
never hand-edit a release version. Feature and fix PRs carry no changeset: once the work has landed,
changesets for it go in their own PR (`pnpm changeset` -> pick patch/minor/major + a summary), so
the bump and summary describe the finished change. The tooling computes the stable version from those. Canary builds ignore changesets and publish continuously (below). The two
published packages (`@openora/core`, `@openora/mcp`) move together as a fixed group.

```mermaid
flowchart LR
    PR["feat/* PR"] -->|merge| DEV[dev]
    CS["changeset PR"] -->|merge| DEV
    DEV -. push .-> CANARY(["npm canary<br/>x.y.z-canary.run"])
    DEV ==>|promote| STAGE[stage]
    STAGE -->|"tag vX.Y.Z-rc.N"| RC(["npm rc<br/>+ GitHub pre-release"])
    STAGE -->|"tag vX.Y.Z"| LATEST(["npm latest<br/>+ GitHub Release"])
```

- **`dev` push -> `canary`** (automatic, always). Every merge to `dev` publishes an immutable build
  (`x.y.z-canary.<run>`) under the `canary` dist-tag, independent of changesets - the base is the
  latest published stable patch-bumped so canary always leads it, and `<run>` is the CI run number
  (a monotonic, sha-free counter). Install with `pnpm add @openora/core@canary`. Nothing is committed;
  this is the rolling dev channel consumers track.
- **rc + stable are tag-driven from `stage`** (`.github/workflows/release.yml` - the tag name IS the
  version).
- **rc**: `git tag vX.Y.Z-rc.N && git push origin vX.Y.Z-rc.N` -> publishes to the `rc` dist-tag +
  a GitHub **pre-release**. A candidate for the upcoming `X.Y.Z`; changesets are left intact.
- **stable**: first `pnpm changeset version` (consumes changesets, bumps `@openora/*`, writes
  CHANGELOGs) -> commit + push `stage` (and fast-forward `dev` so the trunk stays in sync), then
  `git tag vX.Y.Z && git push origin vX.Y.Z` -> publishes `latest` + a GitHub Release.

Auth is a single `NPM_TOKEN` repo secret (an npm automation / 2FA-bypass token). The downstream consumer
and example-demo redeploys fire from the `canary` channel via repo secrets - all encrypted, none public.

## Pull request checks

The `PR triage` workflow sets the risk and semver labels and lists the description sections the diff
triggers in its job summary. It posts no comment. Its **Description has a goal** job fails while the `## Goal`
section is missing or empty, or the description breaks a shape limit in
`docs/standards/pr-description.md` (prose outside Goal, too many bullets, over 150 words). Make that job a required status check on `dev` in the branch
protection settings so a blank description cannot merge.
