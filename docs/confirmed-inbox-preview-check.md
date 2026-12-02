# Confirmed encrypted inbox previews

Rule: While the newest encrypted message loads, show the last confirmed readable message, not “Start a conversation”; keep its actual timestamp and indicate loading.

Code-read inventory:
- All/DMs tabs use the same ConversationRow and unified DM builder. Both now retain confirmed content and expose loading; truly empty ordinary conversations retain their existing invitation.
- ICP inbox preview source uses participant-only activity plus the existing encrypted session. It now retains an older confirmed preview without awaiting the next refresh; actual message time stays separate from latest activity/order.
- latestInboxPreview coalesces overlapping refreshes by account/conversation, reads confirmed history only and publishes newly unlocked content through the existing account-scoped memory store. Failed/locked/closed/foreign session reads never publish content.
- Open DM snapshot and automatic background setup now publish only confirmed previews; unconfirmed outgoing history cannot replace a saved confirmed preview. Existing explicitly optimistic send previews remain separate.
- Messages live preview subscription accepts a known confirmed fallback with loading metadata, then replaces it when current content arrives. Query placeholder and offline cache reconstruction retain loading metadata.
- Messages disk-cache writer still strips encrypted text; only numeric counts/loading metadata persist. Reload without a readable prior message shows loading, not fabricated history.
- Inbox author hydration, direct-row composition, filters, shared read model and realtime preview cache were read; encrypted-specific state passes through the shared DM builder without changing ordinary team/club/group/support behavior.
- Messaging/notification producers are unchanged: this is a read/presentation change, with no stored messages, sent notices, permissions or settings rewritten.

Verification:
- 96 focused checks passed in each backend mode, including confirmed-only selection, fallback timestamp/activity separation, account/authorization guards and ordinary inbox regressions.
- Chromium actual ConversationRow at 411×770 and 1280×1800: prior confirmed text plus loading indicator remains visible, then updates to new confirmed text and clears loading; no page errors. Isolated presentation fixture, not authenticated member acceptance.
- Scoped helpers pass lint; the pre-existing messagesPageCache file reports existing empty-block/any lint findings unrelated to the added metadata types. Preview compilation passes.
- Signed-in two-member and physical-phone acceptance remain unavailable without Internet Identity sessions/device access.