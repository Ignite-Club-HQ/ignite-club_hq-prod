# Encrypted notification entry

Rule: Opening a message from a notification must show the same authorized conversation history as opening it from Messages, then focus the notification's message once readable.

## Code-read inventory

- Bell dropdown (`AppHeader`) and Notifications page: both call `getIcpNotificationRoute`; the shared resolver now strips only the exact conversation's encrypted queue-key prefix. Message, mention and reply kinds all use chat routing.
- Messages page: ordinary row entry opens the normal DM screen; native `?conversation=` entry uses that same shared notification resolver. No separate encrypted screen or legacy plaintext read is introduced.
- Native foreground/system taps (`icpPushTap`, `icpNativePush`): recipient-bound internal URLs enter the Messages handoff. Existing authentication/account checks remain unchanged.
- Native sender authority and DEV/legacy push delivery scripts: queue keys are passed through URL parameters. The receiving frontend now normalizes those keys; no sender, credential or scheduling changes.
- Messaging producer `privateChatNotify`: existing `encrypted-<conversation>-<message>` dedup key remains immutable; the actual encrypted history message ID is the suffix. Notification queue `record_chat_notify_batch` stores that key. No sent notifications or messages rewritten.
- DirectMessagePage: notification polling incorrectly read only ordinary `localMessages`; it now reads the participant-decrypted history shown on screen, refreshes the encrypted session rather than ordinary pages, and passes the exact target into the shared list's first-paint reveal.
- Team, club and group/competition chats: code already supplies the target and polls the history rendered by those screens.
- Broadcast and club-admin chats: code already polls the correct history but omitted the shared list's first-paint target; now passed consistently.
- Shared scroller/virtualized list: exact-target first paint and bounded missing-target reveal already exist; no global timing or permission changes needed.
- Encrypted automatic setup, screen session and saved-history view: retain participant-bound authorization and memory-only decrypted history; unchanged.
- Email notification routing and jump helper: unchanged; focused counterpart tests pass. No new database functions, settings or records.

## Verification

- Focused default-mode run: 48 passed, 6 intentional counterpart skips.
- ICP-mode run including native tap validation: 85 passed, 11 intentional counterpart skips.
- Regression reproduces delayed decryption with empty ordinary history, resolves the exact message and clears jump ownership without plaintext fallback.
- Chromium at 411×770 and 1280×1800: isolated actual shared scroller and jump helper show the target after delayed history arrives; no hidden ancestor, off-screen target or page errors. This is rendering evidence, not a member-session acceptance test.
- Signed-in two-account/physical-phone acceptance unavailable: this user-managed authentication project cannot supply an agent session. No credentials requested, live messages sent or PROD changes performed.