---
'@openora/core': patch
---

Global chat history loads from a new partial index, `chat_msg_global_created_at_idx` on `chat_message (created_at) WHERE room_id IS NULL`. The query used to walk the `created_at` index and skip every room message, so it slowed down with room traffic. The unused `chat_msg_deleted_at_idx` is dropped. Chat migration `0024` builds the new index without `CONCURRENTLY`, so writes to `chat_message` wait while it builds.
