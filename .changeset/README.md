# Changesets

This folder drives versioning and publishing of the `@openora/*` packages to npm. The packages share
**one fixed version** (see `config.json` `fixed`), so a downstream consumer pins a single range. See
[ADR-0022](../docs/adr/0022-domain-distribution-packages.md) and [ADR-0072](../docs/adr/0072-semver-policy-and-release-from-dev.md).

- Add changesets in a separate PR after the feature work lands, never inside the feature PR: `pnpm changeset` (pick bump, write summary).
- The line is in pre mode `rc` (`.changeset/pre.json`) until the first production operator. `pnpm changeset version` writes `X.Y.Z-rc.N` and the CHANGELOG files. A stable release ends pre mode first with `pnpm changeset pre exit`.
- The release checklist, the bump table and the recovery steps are in `docs/standards/versioning.md`. Releases are cut from `dev` by tagging a commit on it; `.github/workflows/release.yml` publishes to npm.

Private packages (`@openora/testing`, `@openora/mcp-server-dev`) are never published: `private: true` excludes them automatically.
