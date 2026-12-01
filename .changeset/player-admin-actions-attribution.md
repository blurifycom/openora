---
'@openora/core': minor
---

Admin player actions now carry attribution. Player notes return the author's name and an `editedAt` stamp; the author can edit (`PATCH /player/{playerId}/note/{noteId}`) or soft-delete (`DELETE`) their own note, nobody else can (a refused attempt is recorded as a denied access), notes added by an approved agent proposal cannot be changed, and each change is audited with the old and the new text (the `player-note` resource gains `update` and `delete` actions, so existing read-write grants cover them). Note content is trimmed and a blank note is rejected. The admin transaction history returns `reviewedByName` next to `reviewedBy`. `listPlayerTags` accepts `includeRemoved` to return unassigned tags (active first) with who removed them, when and why.
