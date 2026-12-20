# ADR-0072: Semver Policy and Release From Dev

**Date**: 2026-12-20
**Status**: Accepted

## Context

The `@openora/*` packages are consumed by operators who pin a range. Before the first production operator, the version numbers, the dist-tags and the release branch were not written down, and the release workflow derived the published version from the tag while the packages carried another one. A promotion chain through a stage branch added a second place where a release could be cut from a commit nobody had tested together.

## Decision

- Changesets stays in pre mode `rc` until the first production operator. The line is `1.0.0-rc.N` until a stable `1.0.0` is cut with `changeset pre exit`.
- Releases are cut from `dev`. A release tag sits on a commit that is on `origin/dev`, and the release workflow refuses to publish otherwise, or when the package versions differ from the tag, or when the commit's checks are not green.
- Every pull request carries exactly one `semver:patch`, `semver:minor` or `semver:major` label. The CI gate in `tools/pr` blocks a missing label or a label below what the classifier detects. A major needs a `## Breaking change` section.
- The public contract, the bump table, the migration rules and the release checklist are owned by `docs/standards/versioning.md`.

## Consequences

**Positive:**

- A consumer can read one document to know what a version number promises.
- A release cannot publish a version that disagrees with its tag, a commit off dev, or a red check.

**Negative / trade-offs:**

- Every feature pull request needs a label chosen up front, and a classifier disagreement blocks the merge until the label is corrected.
- Releases wait for the release PR and the tag, so a fix for a published rc ships as the next version.

**Neutral:**

- Stable `latest` releases use the same checklist with `changeset pre exit` first.
