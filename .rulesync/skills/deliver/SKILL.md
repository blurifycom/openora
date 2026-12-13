---
name: deliver
description: >-
  Take one change from a ticket, work order or raw ask to a checked, reviewed
  draft PR - plan, build, test, check, review, push. Resumable; stops on the plan
  approval, a question or a blocker. Also opens a PR for work already on the branch, and
  promotes `dev`. Use on "deliver <ticket|work-order>", "add feature", "ship
  this", "create pr", "open a pr", "promote <branch>", a fuzzy or broad ask, or
  /deliver [path|ticket] [--ask].
---

# deliver

Read [Delivery workflows - Deliver](../../../docs/standards/skills/delivery.md#deliver) in full before acting. Models per step come from `.rulesync/roles.json`; the brief for whoever writes code is [implementer.md](implementer.md).
