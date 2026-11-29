# Automatic DEV private DMs

## Implemented

- Verified Internet Identity sign-in starts cancellable, non-blocking browser device enrollment on the two pinned OpenCloud DEV messaging authorities only.
- Device signing keys and the retained group-free bootstrap stay AES-GCM sealed on the device under a nonextractable IndexedDB CryptoKey. No key export, administrator key or vetKeys call per message.
- Each new conversation forks the bootstrap into fresh MLS key-package material without changing the account/device signing key. Server-side public packages are immutable per conversation/owner; changed digests, stale/revoked devices and package reuse are rejected.
- Normal DM addresses discover encrypted mode before legacy hooks mount. New empty DEV DMs connect automatically, with no setup-code UI or special URL. Historical ordinary DMs retain the original thread.
- Pending packages fence both ordinary plaintext-send entry points. A peer without setup is a waiting state, not permission to send plaintext.
- Both accounts still accept through their authenticated browser sessions. Visible sign-in background preparation discovers recent direct conversations; package publication emits participant-only socket pokes. Completed setup has no continual per-DM polling on a healthy socket.
- Web Locks serialize setup against background preparation/other tabs; sealed-state CAS remains mandatory. Sign-out/route cancellation closes workers, connections and pending writes.

## Validation and limits

- Locked OpenMLS Rust tests: 12 passed, including fresh packages for separate DMs with the same retained signer and refused foreign-account/device/deployment rebinding.
- Offline real-WASM Chromium checks: 11 groups passed, including automatic two-account enrollment, no-code public exchange, waiting without plaintext, lost-Welcome exact readback, bidirectional decrypted messages and history reopening.
- Focused frontend encryption tests: 85 passed. Compiled Motoko package assertions, messaging service check, all 17 Candid contracts and edited-reader lint passed. Library fixtures are **not** signed-in DEV account acceptance.
- Existing DEV member sessions are unavailable in this sandbox: `lovable auth-session --self` refuses the user-managed backend. No credentials, identities or real messages were fabricated for testing.
- No PROD deployment, service activation, account/history erasure or Supabase/email changes were performed.
- Additional-device linking, native protected storage, Android/iOS acceptance and live matched speed/cost gates remain held. The browser check's roundtrip maximum is not the required live p95/baseline measurement.

## Real-account acceptance after the normal DEV update

### Deployment verified — 29 November, 20:50 UTC

GitHub run `46307966723` deployed commit `47105b06cb6899b28d368cf5d84adb4fe7756f92` automatically before the follow-up deployment request. Both the backend upgrade job and frontend sync job succeeded; no duplicate deployment was dispatched. The served website now includes `automaticSetup-DgfyAtiq.js`, imported by the normal DM page. Both DEV messaging canisters expose matching signatures for public-package publication/read, setup read, Welcome publication and ciphertext-page read. Certified interfaces differ in formatting/type ordering from the checked-in file; full byte equality is not claimed. The signed-out DEV sign-in page renders without page errors.

Website: https://h2knm-vaaaa-aaac5-aadqa-cai.icp.net

This verifies deployment, not authenticated enrollment or actual two-account delivery. PROD, email, existing conversations and accounts were not modified during this verification.

1. Sign into two existing DEV Internet Identity accounts in separate persistent browser profiles on the normal DEV website.
2. Both accounts must share the test club. Start a brand-new empty DM normally; do not add any URL parameters or exchange codes.
3. Keep both profiles open in Ignite. Confirm the encrypted status, send a distinctive Unicode message, reply and reopen both profiles.
4. Confirm both screens retain the exact messages and the canister stores ciphertext-only records. Check an unopened peer waits with no plaintext send.
5. Measure the approved cold/warm speed and matched ongoing resource gates before any broader/native/PROD release.