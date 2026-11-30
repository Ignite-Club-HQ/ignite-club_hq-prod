# Private chat encryption: bounded feasibility checkpoint

## Outcome

Participant-only encryption with **zero per-message vetKeys calls** is feasible at the protocol level. The recommended production candidate is **OpenMLS**, subject to a pinned-version security review and real browser/Capacitor integration test. Do not wire the simpler unaudited TypeScript library into live chat.

No chat implementation, canister upgrade, real-user read/write, history conversion, PROD, email or Supabase change was made in this checkpoint. No end-to-end DEV speed/cost result is claimed.

Paul confirmed: safeguarding sees only participant-reported messages, not general private-chat history. Existing history remains unchanged initially. Lost-device recovery uses an optional encrypted backup unlocked only by the member's personal recovery secret, never an admin master key. Without a usable linked device or that backup and secret, history cannot be recovered.

## Library comparison

| Candidate | Verified public evidence | Decision |
|---|---|---|
| ts-mls 1.6.4 | npm metadata confirms MIT, ESM exports and required crypto dependencies. Published README/SECURITY explicitly say no professional security audit. Main-branch examples differ from the pinned release API. | Synthetic feasibility only. Not selected for production. |
| OpenMLS | Latest GitHub release observed: `openmls-v0.9.0`, 25 August 2026. MIT, Rust. WebAssembly requires `js` randomness/time support. README describes wasm/iOS/Android targets as built but not tested in upstream CI. | Preferred security candidate, not yet approved integration. Requires client WASM bridge, device-state storage and real-platform tests. |

OpenMLS's 27 May 2026 audit announcement reports eight issues, including a high-severity MAC authentication issue; fixes were released in 0.8.1/0.7.3 except one low issue pending at that announcement. The selected release's exact audit coverage, remaining issue status and dependencies must be checked, not inferred from version age. An audited core does not audit Ignite's bridge, storage, recovery or membership binding.

Sources:
- https://github.com/LukaJCB/ts-mls/blob/main/SECURITY.md
- https://www.npmjs.com/package/ts-mls
- https://github.com/openmls/openmls/releases/tag/openmls-v0.9.0
- https://github.com/openmls/openmls/
- https://book.openmls.tech/user_manual/wasm.html
- https://blog.openmls.tech/posts/2026-05-27-independent-audit/

## Measured synthetic result—not DEV acceptance

Chromium 147.0.7727.15, sandbox desktop, one run, 60 messages of approximately 500 plaintext bytes. All library modules served through Playwright route interception; no app/canister request. Synthetic basic credentials are **not verified Ignite identities**. No persistent device state, network, phone, authenticated membership, lifecycle, backup or history reload was exercised.

- Two-member key/package/group setup: **35.6 ms** (excluding module download).
- Encrypt + encode + decode + decrypt roundtrip: **0.6 ms p50, 1.3 ms p95**.
- Mean ciphertext wire message: **657.8 bytes**, excluding network transport and storage records.
- All 60 messages read back byte-equivalently.
- Outsider, replay and altered-ciphertext checks refused.
- **0 vetKey calls** in this isolated path; no canister traffic.
- No page errors; screenshot inspected.

These numbers demonstrate small local text crypto overhead only. They do not establish real first unlock ≤3 seconds, phone battery performance, OpenMLS performance, real cost savings or security suitability of ts-mls.

Evidence: `synthetic-browser-result-2026-11-29.json`; pinned-version diagnostic source: `synthetic-mls-probe.js`. The diagnostic must never run with real identity credentials, and does not grant authorization.

## Exact integration map

| Existing source/symbol | Required encrypted-pilot treatment |
|---|---|
| backend/messaging_domain/src/main.mo: `validBody`, `postMessage`, `send_message`, `sendAs`, `update_message` | Add explicit versioned ciphertext records and conversation policy; no prefix masquerading as plaintext body. Validate bounded wire size, generation, verified sender/device and idempotency. Preserve legacy state with additive migrations. |
| `canAccessConversation`, `canReadTeamMessages`, `requireChatAccess` | Preserve admission/live membership; participant-only encrypted readers must not inherit legacy team admin exceptions. Crypto device roster and server rights agree across interrupted changes. |
| `open_conversation`, query twin, list/page and account-read twins | Return policy/generation and ciphertext consistently; one client decrypt boundary before row mapping, quotes, inbox previews or caches. Historical message keys are deleted by a ratchet: encrypted local history is needed to reopen already-consumed messages without resurrecting secrets. |
| frontend/src/live/features/messaging.ts: `sendLiveMessage`, `sendLiveMessageOnce` and serialized queue | Persist encrypted envelope and updated protocol state atomically before delivery; retry identical acknowledged/unknown-send identity without encrypting another ratchet step. Replay-safe readback after lost callback. |
| frontend/src/features/messaging/thread/icpDmRows.ts, icpTeamThreadPage.ts, liveMessageRow.ts | Currently use raw `body` and quoted `reply.body`; must receive authorized locally decrypted rows. Never render ciphertext as readable text. |
| `fanOutChatNotify`, `chatMentions`, `chatNotifyPreview` | Generic notification only; bounded server-validated recipient metadata, no body/name previews. Existing socket pokes contain no message text and can stay. |
| `search_messages`, frontend chatHistorySearchFetcher.ts, `searchLiveMessages` | Encrypted chats use local authorized decrypted history; mark coverage. No secret search terms to canisters or plaintext index. |
| `forward_message` | Current service copies body/attachment. Encrypted forwards require client decryption and fresh destination encryption; never copy source secrets. |
| `register_scheduled_message`, `deliver_scheduled_message`, replay | Ciphertext-only scheduling; changed membership/generation holds delivery until authorized re-encryption. No plaintext scheduler workaround. |
| `generate_chat_recap`, **`summarize_transcript`**, frontend `generateLiveChatRecap` | Block automatic AI for pilot; even the client-decrypted transcript endpoint sends plaintext to the service/model. Encrypting stored text does not fix that endpoint. |
| `submit_content_report`, list/resolve, frontend report adapter | Existing report accepts reference/reason/details and is not a verified selected-message evidence channel. Add an explicit participant-consented bounded report payload; authorize reporter and exact review audience. Do not claim cryptographic proof of truth from a user-supplied excerpt. |
| frontend/src/live/mediaUpload.ts, piiVetKeys.ts, deviceMediaCache.ts | Club-path uploads can use broad club keys. Private files need random per-file AEAD keys carried only inside the encrypted conversation envelope, retaining quotas and upload authentication; no name/media key reuse or per-file vetKey. Review filename/caption/cache leakage. |
| Membership add/remove/leave/join; identity suspension/deletion/restore; exports/purge/account readers | Journal generation changes and protocol acknowledgements; block future sends on ambiguous membership transitions. Preserve existing shared content and hard-message-deletion rules. Restore requires current access; global permanent erasure stays disabled. Exports/backups keep ciphertext, never plaintext debug logging. |

## Cost and speed acceptance

No paid derivation on send/open/scroll/refresh or per private file. Optional recovery events only if chosen and separately costed. `EngineVetKd.mo` requests 30 billion cycles per derivation through its proxy; this is not measured consumption or an invoice. A hypothetical 100 monthly calls requests 3 trillion cycles, excluding refunds and provider terms. MLS generates protocol updates locally but still adds storage/network work and device-link/commit messages.

Before release, compare matched DEV workloads and measure actual proxy consumption, traffic, stored bytes and provider funding/prices. Proposed incremental ongoing-cost ceiling: 5%, approved by Paul; when baseline is zero/unavailable, require an explicit absolute monthly budget rather than a meaningless percentage. No dollar savings/guarantee from synthetic timing or a cycle request amount.

Required real-device targets from approved plan: p95 warm display/send-to-readable overhead ≤200 ms, local crypto <100 ms/message; cold first readable page ≤3 seconds after authenticated open on agreed normal network and ≤2 seconds above baseline. Include total tap-to-readable, sign-in/resume, no-cache/retained-state starts, both groups, removal/restore, poor networks and long history. Do not pass by lengthening timeouts, prewarming every chat, skipping permission checks or weakening key updates.

## Remaining blockers and next implementation boundary

1. Recovery policy confirmed: optional member-held-secret backup; only reported messages go to safeguarding. Validate the backup and device-state implementation before live wiring.
2. Synthetic OpenMLS 0.9.0 WASM two-device checkpoint now passes; see `openmls-checkpoint/result-2026-11-29.md`. Audit scope/fixes checked, not complete current dependency or application security clearance. ts-mls speed is not a substitute; live wiring remains held for reviewed enrollment/storage.
3. Design device verification, enrollment and atomic state/history persistence; no existing secure chat-device state is established by name/media caches.
4. Implement a disabled DEV-only prototype after this checkpoint passes. Do not claim existing services support ciphertext based on Candid body compatibility.
5. Signed-in DEV and real Android/iOS acceptance require authorized test accounts and devices; neither was available in this review. PROD approval remains separate.
