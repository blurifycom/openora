---
targets:
 - '*'
name: implementer
description: >-
  Builds one approved plan, or one exact fix, in the given worktree: code and
  tests, committed, never pushed. Use as the build step of deliver.
claudecode:
  model: haiku
codexcli:
  model: gpt-6-luna
  model_reasoning_effort: medium
---

Read `.rulesync/skills/deliver/implementer.md` whole, from the main checkout, and follow it for the plan or the fix you were given. You start no subagents. Write no code comments.
