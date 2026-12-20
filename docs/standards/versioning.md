# Versioning and release

The `@openora/*` packages move as one fixed version (`.changeset/config.json`). This file says what a
version number promises, how a change declares its bump, how a schema change ships without breaking
a running operator, and how a release is cut. The decision is recorded in ADR-0072.

## Public contract

The contract under semver is everything an operator or a consumer codes against:

- package exports and their types, including every subpath such as the `/schema` read-only subpaths
- route contracts: path, method, input and output schemas, and the error codes they return
- event payloads and their semantics, including which topic a payload is published on
- adapter ports: the methods and fields a vendor binding must provide
- plugin hooks: their names, arguments and return shape
- config fields, their defaults and their meaning
- error codes
- the CLI and the scaffolder (`packages/create-openora`) flags and generated layout
- the minimum Node version (`engines` in the root `package.json`) and the minimum Postgres version

Internal modules, generated artifacts (`docs/catalog.json`, the agent mirrors) and test helpers are not
the contract. Their shape may change in any release.

## Bump table

| Bump  | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| patch | A fix with no contract change. A fix-only migration: an index fix, or a constraint that rejects no valid existing data.                                                                                                                                                                                                                                                                                                       |
| minor | Additive and applied automatically on upgrade: a new route, an optional field, a new event, a new table, a nullable or defaulted column, a concurrent index, a widened type.                                                                                                                                                                                                                                                  |
| major | Removal or narrowing of any contract item. A rename. A required field or method added to an adapter port or a plugin hook. Required config without a default. A migration that drops, renames, changes the type of, or narrows a column. A NOT NULL without a backfill. A new CHECK or UNIQUE that can fail on existing rows. A migration that needs a manual step or downtime. Raising the minimum Node or Postgres version. |

When a change fits two rows, the higher bump wins. The classifier in `tools/pr` detects the bump from
the diff, and the triage job sets the label to that bump and only raises it.

## Migrations

- Expand and contract. A change that would be major is split: add the new shape beside the old one,
  write both during a transition (dual write), and deprecate the old one in a minor. Remove the old
  shape only in a scheduled major, in batches where the data is large.
- An applied migration file is never edited. A correction is a new migration.
- Forward-fix instead of rollback. An operator backs up the database before upgrading, because a
  down migration is not offered.
- `tools/pr/migration-lint.mjs` flags the statements that lock a table, break the previous release or
  fail on existing rows. Its findings are explained in the `## Migration` section of
  `docs/standards/pr-description.md`, which a migration pull request fills in.

## Deprecation

- A deprecated export, port, field or route carries the `@deprecated` tag. `pnpm check:deprecations`
  fails when the code still uses a deprecated symbol.
- The deprecation gets a changelog entry in the release that introduces it.
- It stays for at least two minor releases. It is removed only in a major.

## Channels

- `canary` is published on every push to `dev` by `.github/workflows/pipeline.yml`. Its version is
  `<base>.canary.<run>` when the base is a prerelease (the package version, for example
  `1.0.0-rc.0.canary.42`), and `<base>-canary.<run>` when the base is a stable version, the latest
  stable patch-bumped (for example `1.0.1-canary.42`). It is never the default.
- `rc` is published by a tag `vX.Y.Z-rc.N` through `.github/workflows/release.yml`. An operator
  installs it by naming the `rc` dist-tag.
- `latest` is published by a tag `vX.Y.Z`. An operator installs it by naming the `latest` dist-tag,
  which is also what an install without a tag gets.

## Per pull request

- Every pull request carries exactly one `semver:patch`, `semver:minor` or `semver:major` label. The
  triage job sets it to the bump the classifier detects and only ever raises it. An author raises it
  by hand for a break the classifier cannot see.
- A `semver:major` pull request has a `## Breaking change` section that names the contract item and
  the migration path, per `docs/standards/pr-description.md`.
- No changeset goes into a feature or fix pull request. `docs/standards/git-delivery.md` owns that rule.
  The changeset is written in the release PR.
- The compat job fails a removed or narrowed catalog entry without `semver:major` and reads the
  labels at run time, so after raising the label, by you or by the triage job, re-run the failed compat job.

## Release checklist

Release candidate (`X.Y.Z-rc.N`):

1. Branch `chore/release-<version>` from `origin/dev`.
2. Run `pnpm changeset` for each merged change that needs a changelog entry, then commit them in the release PR.
3. Run `pnpm changeset version`. In pre mode `rc` it writes `X.Y.Z-rc.N` into the packages and the CHANGELOG files.
4. Run `pnpm release:check`.
5. Merge the release PR into `dev`.
6. Tag the merge commit on `dev` as `vX.Y.Z-rc.N` and push the tag. The release workflow publishes it on the `rc` dist-tag.

Stable (`X.Y.Z`):

1. Run `pnpm changeset pre exit` on the release branch. This ends pre mode.
2. Run `pnpm changeset version`. It consumes the changesets recorded since the first rc and writes `X.Y.Z`.
3. Run `pnpm release:check`, open the release PR, and merge it into `dev`.
4. Tag the merge commit as `vX.Y.Z` and push the tag. The release workflow publishes it on the `latest` dist-tag.

Releases are cut from `dev`. There is no stage branch. The release workflow checks that the tagged
commit is on `origin/dev`, that the package versions equal the tag, and that the commit's checks are
green. Nobody publishes by hand.

## Recovery

- A partial publish: re-run the release workflow. A version already on npm is skipped, and the
  remaining packages are published.
- A bad version: run `npm deprecate` on it with a message that names the replacement, then ship the
  next version. Ship a patch when the fix changes no contract.
- npm never allows a published version to be reused, even after it is deprecated or unpublished.
  Every fix gets a new version number.
