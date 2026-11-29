# Ignite message encryption: comparison and recommended plan

## Recommendation

**Yes—encrypt direct messages and explicitly private groups first, then assess club-wide chats.** Aim for participant-only end-to-end encryption, not merely a shared key that hides text in storage. Do not reuse the app-admin name key or club photo key for private messages.

Start with bounded OpenCloud DEV feasibility and a prototype. No production release, history rewrite, email-mode change or live account mutation is approved.

**Decision awaiting Paul:** whether safeguarding staff see only messages deliberately reported by participants (recommended), or are disclosed readers of private chats. Hold the reader/recovery policy until answered; there must be no hidden administrator backdoor.

## How other apps compare

| App | Message protection | Lesson for Ignite |
|---|---|---|
| Signal | End-to-end encryption; linked devices and encrypted backups. | Plan device linking and recovery, not just message encryption. |
| WhatsApp | Personal DMs/groups are end-to-end encrypted; business/AI differ. | Familiar group chat is possible; AI/backups need explicit boundaries. |
| Telegram | Cloud chats are client-server encrypted; Secret Chats are end-to-end/device-specific. | Cloud convenience is not participant-only privacy. |
| Slack | At-rest/in-transit encryption and organisational access, not participant-only E2EE. | Service-readable text supports search/admin, but offers different privacy. |

Official sources: Signal backups and linked devices [1](https://support.signal.org/hc/en-us/articles/9708267671322-Signal-Secure-Backups), [2](https://support.signal.org/hc/en-us/articles/360007320551-Linked-Devices); WhatsApp privacy and backups [3](https://www.whatsapp.com/privacyquestions), [4](https://blog.whatsapp.com/end-to-end-encrypted-backups-on-whatsapp); Telegram technical FAQ [5](https://core.telegram.org/techfaq); Slack security [6](https://slack.com/resources/why-use-slack/security-at-Slack).

**For Ignite:** participant privacy for sensitive chats, existing club-wide collaboration initially. Client-side encryption alone is not Signal-equivalent security.

## Ignite today

Repository inspection confirms ordinary `messaging_domain` text is access-controlled, not content-encrypted. The service processes it for search, notification previews, mentions, forwards, scheduled sends and AI recaps. Photos/files are encrypted, but shared club keys are too broad for private chats. Existing vetKeys/auth infrastructure can help; recent name-unlock delays show why cold setup must be measured. This is source inspection, not live acceptance.

## Scope and user experience

- Pilot new DEV direct messages, then explicitly private groups. No new chat-management screens. Staff/club-wide threads and email parity are later phases; email stays unchanged and ICP never falls back to Supabase.
- Preserve history unchanged initially with an explicit encryption-start boundary. Never label older plaintext as encrypted. Later conversion requires a separately approved resumable procedure preserving replies, authors, timestamps and files.
- Once encrypted, reject plaintext from old clients or failed setup. A rollback may pause sending but must preserve ciphertext readers; never silently downgrade.

### Changes to familiar features

| Feature | Proposed private-chat behaviour |
|---|---|
| Text/replies/edits/forwards | Encrypt text and quotes; re-encrypt forwards for their authorized destination. |
| Photos/files | Conversation-specific protection for new attachments, captions and sensitive filenames. Club-key files need reviewed conversion before participant-only claims. |
| Search | Local decrypted-history search, distinguishing downloaded history from unsearched pages; no plaintext server index/query. |
| Notifications | Generic “New message”; no text through queues, push workers or Firebase. Device-decrypted previews come later. |
| Mentions/reactions/polls | Declare remaining metadata; encrypt sensitive payloads or hold unsupported pilot features. Preserve authorized poll-voter visibility. |
| AI Catch Me Up | Hold server recaps for encrypted chats; later assess on-device AI or explicitly consented sharing. |
| Scheduled sends | Ciphertext only; stale membership/generation rejects delivery until an authorized client re-encrypts. No stored plaintext workaround. |
| Abuse reports | Participants explicitly share selected messages/context; disclosed exception, not blanket access. Review evidence provenance without promising unforgeable reports. |

## Technical design and security gates

### Choose a proven conversation protocol

**Preferred:** evaluate a maintained Messaging Layer Security (MLS) library for DMs and groups, checking browser/Capacitor support, security review, licence, maintenance and bundle cost before selection. MLS standardizes asynchronous group keys with forward secrecy and post-compromise security [7](https://www.rfc-editor.org/info/rfc9420/). A standard does not certify our implementation. Never hand-roll a ratchet; return a documented alternative if no suitable library works.

**Not simply the admin-name design:** a deterministic vetKey per conversation generation offers access-controlled client encryption, but not forward secrecy or post-compromise recovery by itself. Canister key-release rules/governance remain part of its trust boundary. vetKeys provides encrypted client key delivery and separate scopes [8](https://docs.internetcomputer.org/concepts/vetkeys/), not automatic Signal-equivalent protection.

Reuse auth, placement and deployment tooling—not name/media keys. VetKeys recovery is optional and needs a trust/cost review.

### Required protections

- Verify device identity/membership; prevent silent reader addition/key substitution. Isolate DEV/PROD, conversations and key generations, including cross-group routing.
- Preserve live server admission/membership/blocking checks. Crypto membership must agree after interrupted updates. Removal/suspension/soft deletion block new access and rotate future-message keys; restore only with current entitlement. Permanent erasure remains disabled.
- Rotation cannot retract downloaded history/keys/screenshots. No pre-join history by default; deliberate sharing is separate.
- Only devices decrypt. Store ciphertext/necessary metadata; use proven authenticated encryption, replay protection and conversation/sender/message/generation binding.
- Review native secure storage and web storage, isolate accounts, clear session memory on sign-out and encrypt saved history. Do not inherit long-lived club caches unexamined.
- Verified linking/removal, offline synchronization and explicit lost-device recovery; no plaintext backup/admin master key. Losing every device/recovery secret may lose history.
- Disclose metadata visibility, compromised-device/recipient risks and malicious-web-client limits. Review publisher/controller trust before privacy claims.

## Performance and vetKeys cost gate

**No vetKey calls for messages/files/chat opens/scroll/refresh in MLS.** Optional device/recovery use only. Reuse authorized state, coalesce setup, decrypt visible pages, preserve virtualization/cancellation. Never skip security rotation to save money.

Relay budget: **30 billion cycles/call** (`EngineVetKd.mo`); hypothetical 100 monthly calls request 3 trillion. Consumption/refunds/cash charges unmeasured; no blind paid retries.

**Cost gate:** proposed ≤5% extra ongoing cost versus matched DEV activity, including relay/storage/traffic; Paul approves the budget. Verify provider terms—no dollar guarantee yet.

**Mandatory targets—not results:** p95 warm display/send-to-readable overhead ≤200 ms; local crypto <100 ms/message. On an agreed normal network, cold/no-cache first readable page ≤3s after authenticated open, ≤2s above baseline. Also measure total tap-to-readable, including auth/resume. Test real phones/web, both groups, long histories, weak networks and membership changes. Failed gates block rollout; fix design, not timeouts or hidden prewarming waits.

## Implementation sequence

1. **Feasibility/policy checkpoint:** settle safeguarding, history and recovery; assess one maintained library; map every body-processing/file-audience path. Deliver a concrete design and cost estimate before selecting the protocol.
2. **DEV-only DM prototype:** disabled-by-default pilot on existing canisters, additive state/contracts and regenerated bindings. Include verified devices, encrypted sends/reads/edits/files, generic notifications, explicit reporting/errors and old-client rejection. Preserve names, stable data and auth; no recreation or bulk history conversion.
3. **Private groups/lifecycle:** joins, removals, suspension, soft deletion/restoration, recovery, offline concurrency and cross-group users. Test outsiders, substituted keys, tampering, replay and interrupted generation changes. Prove former members cannot decrypt subsequent ciphertext, while documenting old-history limits; preserve unrelated content.
4. **Real DEV acceptance/security review:** authorized disposable accounts on web and real Android/iOS. Check canister storage, queues, logs, schedules, backups and AI contain no pilot plaintext. Measure speed/cycles; validate backend, frontend, Candid compatibility and deployment checks. Fixtures alone do not qualify.
5. **Separate PROD proposal:** only after DEV passes, return exact tested commit, findings, limitations, metrics and migration/rollback procedure. Paul separately approves deployment/limited rollout via normal main-to-prod promotion; no DEV keys/data copied. Club-wide/email changes remain later decisions.

## Immediate next step

Approve the **bounded DEV feasibility/prototype**, subject to the safeguarding decision—not encryption of every existing thread. First prove two DEV accounts can exchange/reopen private text/files promptly without service plaintext or broken account/recovery safeguards.

**Status:** comparison and plan only; no implementation, live acceptance or PROD changes.
