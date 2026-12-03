# DEV DM encryption and deletion final checks

Updated 1 December 2026. **Ready for owner-run single-device DEV acceptance, not signed off for concurrent multi-device use or PROD promotion.** No encryption protocol, registry, infrastructure or stored messages were reset or replaced.

## Implemented
- Device challenges retain their exact nonce/revision/expiry CAS but do not invalidate an immutable enrolled ID/signing key. Ordinary enrollment cannot silently replace active devices; a separate confirmed replacement challenge is required at completion.
- Actual device revocation renews the same conversation into a fresh MLS generation. Old ciphertext and original sealed keys/history are retained, packages are retired rather than reused, and new consent/Welcome is required. Historical transport is read-only and freshly participant-authorized; no admin key or plaintext fallback exists.
- The default generation-one transport cannot adopt another generation. Confirmation restarts account-scoped background discovery. Web vault records retain only their original sealed/key/scope shape; native key-slot metadata remains native-only.
- The club admin reader keeps freshly verified aliases in the same execution segment. Delete-for-everyone requires current live global admin authority and exact conversation participation, rechecks local fences after the remote call, and distinguishes unavailability from denial.
- PRs #1749–#1754 remain intact, including the existing persistent identifier counter and immutable migration. PR #1754 DEV workflow 46600117860 succeeded for ee055af8e5e6c78f4912476c40af04043fb1db92.

## Verification
- 166 private-chat and affected transfer regression checks passed in each of the email/default and ICP configurations; 35 deployment/discovery, generated-contract syntax and fingerprinted worker-asset checks passed. Candid drift passed for 17 active contracts.
- Messaging and club compile with pinned Motoko 1.16.1; messaging additive migration compiles without changing existing state types or applied migrations.
- Bounded renewal policy tests execute for both DEV messaging authorities; exact participant deletion, linked-alias denial/freshness and global role scope policies execute successfully.
- 13 Chromium real-WASM/IndexedDB verification groups passed on desktop and phone emulation, including two-way encrypted delivery, replay/tamper refusal, exact unknown-delivery reconciliation, refresh/reopen, separate account keys, new generation MLS groups in both authorities, and cancelled/confirmed vault replacement with retained old keys.
- The real MLS worker was compiled from locked dependencies and its public asset fingerprint and generated fallback were checked. No source-relative WASM import is used.
- All eight private-chat runtime modules now compile and execute successfully: devices, ciphertext, packages, renewal, activity, pilot gates, private names and exact-participant deletion. Real TweetNaCl signing/verification executes in the device/ciphertext tests. The existing IC-target Wasmtime 51.0.0 host runs their initialization assertions with bounded fuel; network/message calls fail closed. This avoids the unsupported WASI target without modifying the cryptography dependency or mocking signatures. These are pure compiled backend tests, not replica/cross-canister or live authenticated acceptance.
- One package test was stale: it expected a registry-revision advance alone to invalidate a retained credential, contradicting the implemented abandoned-enrollment fix. It now proves the exact spare survives that advance and proves actual revocation still rejects a fresh spare. No production authorization rule was relaxed.
- Full-source application (`tsconfig.app.json`), Vite tooling (`tsconfig.node.json`) and configured strict target (`tsconfig.strict.json`) checks pass with `oj typecheck -p <target> --noEmit --pretty false`. The application target includes all `src`, including tests; the configured strict target is narrower, not a claim of strict-mode coverage for every application file. No diagnostic baseline was enlarged, source excluded or compiler strictness reduced.
- Fixed five diagnostic causes: WebCrypto buffer ownership at the existing hash boundary, inferred Welcome buffer type, optional historical endpoints incorrectly requiring SDK `withOptions` properties, missing JavaScript-helper declarations/duplicated suppression, and the strict configuration's obsolete non-relative path setup. These corrections introduce no new encryption/session architecture. Preview compilation is successful.

## Deployment and acceptance limits
Only main/DEV code is changed. No PROD merge, grant, deployment or data write was performed. Existing canisters, IDs, infrastructure, historical records and encryption registries are preserved; no reset, reinstall or recreation is used. Email authentication code for retained clubs is unchanged.

Read-only GitHub evidence confirms the latest deployed encryption source `b27312f5406c76e73b4bc2924e1e7218be9ba1b1`: [DEV workflow 46605754999](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46605754999) completed successfully. Source build finished 08:23:07 UTC, backend finished 08:26:00 UTC, and frontend finished 08:28:27 UTC. Neither backend nor frontend was skipped. The backend job uses upgrade-only before/after module-hash checks; this report relies on that successful job rather than claiming a separate owner-authenticated management readback.

Public DEV website readback returned HTTP 200. `/wasm/ignite-private-chat-422c25570035684e.wasm` exactly matches the reviewed local bytes and SHA-256 `422c25570035684e777a5d1c82e672c898596bed18bd25e1886f419469e08eac`. DEV derivation-origin and alternative-origin documents returned HTTP 200. This verifies public assets, not an authenticated conversation. The small validation corrections in this request are additional to that deployed commit; their publication is not claimed before the platform saves/publishes them through the existing main workflow. Backend implementation and Candid contracts were not changed in this validation request.

Real authenticated two-member messaging/replacement/deletion, ordinary/admin name display, supported origin switching and physical phone acceptance remain unverified. The available sign-in helper refuses the user-managed backend; no usable Internet Identity member session or physical phone is available. Synthetic principals and service-shaped fixtures grant no live acceptance or PROD promotion authority. History cannot be recovered if all participant-held keys and the personal backup recovery secret are lost.

## Concurrent devices and origins

**Desktop + iPhone + Android cannot currently use the same encrypted DM concurrently without replacement.** The registry already supports up to eight active approved devices, but automatic frontend enrollment supplies no approving device/signature and offers explicit replacement when another device exists (`browserSetup.ts:255–292`). Separately, `privateChatCiphertext.mo:52–79` and the frontend transport require exactly two roster entries: one device for each of two humans. Approving a second device at registry level alone would therefore not make an existing DM readable on it. Renewal requires actual revocation and is not additive linking.

IndexedDB is isolated by browser origin/profile and native WebView container. Matching Internet Identity across supported origins does not transfer encryption keys. Opening another origin can therefore require replacement even when the login principal matches. Do not copy live ratchets, reuse signing credentials, share raw storage keys or change sign-in origins as a workaround.

Additional bounds remain: 128 active sessions, 256 receipts per session, and 32 session generations; these are existing implementation limits, not expanded by this work. They need product acceptance/capacity review before treating the implementation as unrestricted mainstream messaging.

### Minimum future changes — recommendation only
1. Wire the existing registry's additive approved-device enrollment into the frontend, with both signatures over the backend's exact canonical challenge, expiry and CAS. Keep explicit replacement separate. The standalone `deviceLink.ts` proof format is not interchangeable with that endpoint.
2. Extend the existing MLS/session membership path to approved devices of the same two human participants, with authenticated membership commits/Welcome, device-bound packages and per-device delivery/history. Keep generation/state CAS, retained ciphertext, revocation and no-plaintext rules. Simply changing a member-count check is unsafe; no protocol replacement or admin key is needed.
3. Test linked-device lifecycle and native artifact inclusion before releasing that bounded extension. Existing encrypted backups recover readable history with a personal secret; they are not transferable live-session credentials.

## Native secure storage and build compatibility

Source and installed-plugin audit: Capacitor's fixed store app ID, bundled `dist-live`, Android HTTPS scheme and existing Codemagic Android/iOS `cap sync` steps remain compatible and unchanged. The declared/installed native credentials plugin is version 8.6.8. Codemagic remains PROD-only; no native store build, store upload or PROD action was run.

`deviceKeyCustody.ts` stores the local wrapping key through Android Keystore-encrypted private preferences or iOS Keychain. IndexedDB retains sealed state and a native slot reference, not that raw key. On reload the imported AES-GCM key is nonextractable. Unit tests exercise a mocked credentials plugin: **they do not execute Android Keystore or iOS Keychain**.

Security qualifications: the raw wrapping key passes through the native bridge and JavaScript as a base64 credentials string. Nonextractability applies to the imported WebCrypto key, not the whole bridge path. The selected plugin storage path does not require biometrics; hardware backing/StrongBox is not guaranteed. iOS's ordinary path does not explicitly set a `ThisDeviceOnly` policy. Do not claim Secure Enclave-only, biometric-gated or uniform hardware custody. No stronger policy was silently enabled, because changing storage branches needs migration and real-device lifecycle testing.

## Manual DEV acceptance checklist

Use two existing admitted DEV members, including one authorised participant app admin, in both DEV messaging groups. Use disposable test conversations for destructive checks; never delete historical production conversations.

1. Send both ways in a new DM and reopen an existing encrypted DM with its original browser keys; confirm saved names, latest previews, unread counts and notification entry.
2. Refresh, close/reopen the browser, sign out/in, and sign out while sending. Confirm delivery reads back on the peer, no duplicate send and old readable history remains.
3. Begin enrollment on another browser/device, cancel or abandon it, then prove the original device still sends/reads. Explicitly confirm replacement for each participant in turn; confirm the same DM ID and recoverable historical text remain.
4. Repeat on supported DEV website origins. Expect independent key storage and the current replacement restriction; an origin switch must never silently replace a device or fall back to plaintext.
5. Ordinary member deletes for self only; peer history remains. Participant app admin deletes the disposable DM for both; ordinary user and nonparticipant admin attempts reject. Recreate a DM and confirm a different persistent ID.
6. On actual physical iPhone and Android builds, confirm the shipped plugin is present, key retrieval survives app restart/lock/background/sign-out, failure produces a safe recovery action, and an app upgrade preserves readable history. Browser phone emulation is not sufficient. Existing store builds target PROD, so DEV native testing needs an explicitly isolated local DEV build; do not retarget or trigger Codemagic's PROD workflows.
7. Simultaneous same-account desktop/iOS/Android messaging is an acknowledged **unsupported** acceptance case until additive session devices are implemented; do not approve replacement if the goal is retaining all three devices.

The 13 automated browser verification groups use real MLS/WASM/WebCrypto/IndexedDB in desktop Chromium and phone-shaped Chromium, with synthetic principals and fixtures only. No physical phone, native simulator, signed IPA/AAB or live two-account recovery was exercised.
