# Production shared-chat encryption

The OpenCloud PROD release enables vetKeys for new Internet Identity messages in team, group, club, club-admin, competition and announcement threads. It uses the existing shared-thread format and the messaging, notification and PII canisters for each production group. Email sign-ins continue through Supabase.

Each shared-thread key is scoped to the messaging authority, conversation and membership epoch. The PII relay verifies current access with the owning messaging canister before and after deriving a key. The client verifies the derived key and checks the conversation, sender and message binding when opening ciphertext. A member can retain any key or plaintext they previously received. Epoch rotation limits future access after a membership change. Within an epoch, messages share the same key. [DFINITY vetKeys guidance](https://skills.internetcomputer.org/.well-known/skills/vetkeys/SKILL.md)

PROD keeps recently used keys in a bounded in-memory cache for the signed-in session and combines concurrent requests for the same key. A device with a cold cache derives its own key through the same member authorization. Existing shared-chat messages remain readable in their stored format. Pending plaintext schedules retain their content and show a rescheduling error when due. New sends require encrypted payloads.
