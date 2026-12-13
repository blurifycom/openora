---
'@openora/create': minor
---

The consumer template drops these agents: builder, compliance-reviewer, debugger, deployer, expert, quality-reviewer and security-reviewer. It drops the enhance-prompt skill. The ship, create-pr, fix-pipeline and fix-review-comments skills are stubs for one release and point to deliver and babysit.

`tools/sync-agents.mjs` now deletes a retired file only when it matches the last render, and warns otherwise.
