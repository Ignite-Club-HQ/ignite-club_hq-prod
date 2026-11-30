# DEV private-chat ciphertext delivery — 29 November 2026

## Status

**Storage contracts and a typed real-canister delivery adapter are implemented and held. Ordinary DEV chat screens are not yet connected, no live encrypted message was stored, and the selected two-account DEV test was not performed.**

No workflow was dispatched, canister upgraded/recreated, identity created/exported, or existing account/history changed by this work. No PROD/mainnet, Supabase, email or hosting configuration was changed.

Paul selected **Paul Cranwell (Admin)** and **Paul** for eventual DEV acceptance. Their existing DEV Internet Identity principals have not been authenticated or verified here. An email login cannot substitute for an ICP account or become a Supabase ciphertext relay. The sandbox session helper refuses this user-managed backend; the official ICP CLI sign-in callback also cannot authenticate a user's passkey from a remote/headless sandbox. No credentials were requested.

## Implemented

- `privateChatCiphertext.mo`: additive bounded ciphertext-only session storage, bound to an existing **empty** two-participant DM and two exact enrolled device keys/revisions. Both owners must accept; the initiating device publishes an immutable encrypted MLS Welcome only after both accept. Exact retries return the original receipt; a message-ID collision with changed bytes refuses.
- Seven consensus endpoints: `prepare_private_chat`, `accept_private_chat`, `publish_private_chat_welcome`, `read_private_chat_state`, `send_private_chat_ciphertext`, `read_private_chat_ciphertext`, `read_private_chat_ciphertext_page`.
- Endpoint guards require the exact DEV identity and messaging authorities plus admission configuration. Both enrollment and ciphertext release functions remain compile-time `false`, with no environment/URL/admin bypass. Reads and writes retain the original caller, peer admission, removal accounting, private-name writer accounting, live DM audience, current device revisions, blocking, deletion and transfer checks after awaits.
- Empty new migration `20261129_071544.mo`; existing migrations and legacy message schemas are unchanged. Rekey/merge already refuses enrolled credential owners. Existing encrypted data is never copied or transformed.
- Legacy `postMessage` and `sendAs` refuse bound encrypted sessions, including scheduled/forwarded/replayed legacy sends; ciphertext does not enter plaintext search, AI recaps, notifications or legacy message tables. This slice adds no push delivery.
- Generated typed contracts for both frontend trees. `CanisterCiphertextTransport` connects through the existing live messaging actor and validates the complete DEV host/identity/messaging/account binding before connecting. No actor casting, legacy send adapter, root-key fetch, Supabase fallback or automatic retransmission.
- `DevEncryptedChat.sync()` pages ciphertext through the typed adapter and commits each delivery cursor **with** sealed MLS state/history. Own echoes must match the exact durable outbox and need no new crypto. A failed read/save, missing sequence, tamper, revocation or changed audience cannot skip unread messages. Restored sessions resume the encrypted cursor; unknown sends use exact receipt readback only.
- Corrected cross-realm unsigned-byte serialization exposed by real delivery/echo tests. Worker/transport structured-clone bytes remain bytes inside sealed candidates.

## Bounded pilot policy

128 sessions per messaging canister; 256 messages per session; 20,480 bytes per ciphertext; 16,384 bytes per Welcome; at most 32 messages per page. Capacity refusal preserves existing records; there is no automatic deletion/eviction. Exactly one enrolled device per owner is bound in this slice. Changed registry revisions stop delivery rather than silently replacing keys; device relinking/epoch transitions remain separate unfinished work.

These are preparation bounds, not a production retention policy. All cryptography remains client-side, with no per-message vetKey derivations and no administrator key.

## Verification completed

- Full messaging service `mops check --no-check-limit` and `mops build` succeeded. Final authorization additions were rechecked with the full migration chain.
- Stable compatibility against the previous committed actor's independently compiled `.most` passed; migration adds an empty map and retains all previous state fields.
- Compiled Motoko storage assertions executed in the existing local Wasmtime host, which refuses outgoing messages: signed two-owner device enrollment, unauthorized callers/devices, consent, empty-history boundary, exact Welcome binding, cross-conversation/canister/epoch/revision refusal, exact-byte idempotency, limits, pages, peer revocation and changed audiences passed. This host is not a replica or live service.
- 70 frontend checks pass in each configured sign-in mode (**140 total**), including all existing private-chat foundations. New tests cover typed reads/writes, identity/deployment isolation, timeout/abort with no resend, exact receipts, sealed page cursors, failed persistence, own echoes, missing sequences and revoked sessions. Changed-source ESLint passed.
- All **203 pre-existing method signatures** compare equal against the previous generated Candid factory. Exactly seven new methods were added; 17 active canister contracts pass drift checks and ordinary messaging admission regressions pass.
- **Seven offline Chromium groups** pass, using the pinned real OpenMLS WASM, actual browser workers and sealed IndexedDB. The new group sends ten messages in both directions through an exact service-shaped typed-adapter fixture, decrypts on the receiving worker, refreshes without replay, restores a closed session, and receives the next message. Existing replay/tamper/lost-reply/key-isolation groups remain passing. All external requests are refused. This fixture is not a live canister, real signed-in account or accepted relay.
- Observed offline maximum roundtrip was about 382 ms; this is **not** matched DEV p95 timing, real-phone performance or provider-cost acceptance.

## Remaining before real DEV chat use

1. Finish authenticated owner-side device enrollment, exact key-package publication/digest checking, participant consent and durable Welcome/group initialization; no test/generated identities in the app.
2. Complete protected device-key handling and reviewed web/native bridge lifecycle. This code is not imported by ordinary chat screens while that work and authenticated acceptance are missing.
3. Run dedicated authenticated acceptance against the upgraded DEV service using the two selected existing DEV Internet Identity accounts: ciphertext readback, receiving-device decryption, reopen/resume, rapid sends, lost replies, membership/device revocation and changed audience. Existing populated DMs must remain untouched; use a separately authorized empty pilot DM.
4. Separately review the narrow DEV activation change only after acceptance prerequisites are available. Neither immutable release hold was removed in this work.
5. Complete physical web/Android/iOS recovery and matched cold/warm speed/cost gates before rollout. No PROD approval follows from these offline results.

**Open task:** real chat-screen integration and the selected two-account DEV acceptance remain incomplete, blocked by authenticated account access plus unfinished secure enrollment/Welcome/device-key orchestration. No live-encryption claim is made.
