# Automatic DEV private DMs

## Implemented

- Verified Internet Identity sign-in starts cancellable, non-blocking browser device enrollment on the two pinned OpenCloud DEV messaging authorities only.
- Device signing keys and the retained group-free bootstrap stay AES-GCM sealed on the device under a nonextractable IndexedDB CryptoKey. No key export, administrator key or vetKeys call per message.
- Each new conversation forks the bootstrap into fresh MLS key-package material without changing the account/device signing key. Server-side public packages are immutable per conversation/owner; changed digests, stale/revoked devices and package reuse are rejected.
- Normal DM addresses discover encrypted mode before legacy hooks mount. New empty DEV DMs connect automatically, with no setup-code UI or special URL. Historical ordinary DMs retain the original thread.
- Pending packages fence both ordinary plaintext-send entry points. A peer without setup is a waiting state, not permission to send plaintext.
- Both accounts still accept through their authenticated browser sessions. Visible sign-in background preparation discovers recent direct conversations; package publication emits participant-only socket pokes. Completed setup has no continual per-DM polling on a healthy socket.
- Web Locks serialize setup against background preparation/other tabs; sealed-state CAS remains mandatory. Routes release retained connections, while sign-out closes all connections and pending work.

### Phone-browser speed improvements — 29 November, 22:48 UTC

- An account-lifetime, memory-only pool retains up to ten full-deployment/conversation-bound chat connections. Foreground routes and background readers share one setup; mounted connections are not evicted, idle ones may be. Sign-out/account changes close the entire pool; failed setup connections are discarded. No extra persistent plaintext/key cache was added.
- Warm reopening reuses the authorized screen/key. Cold reopening uses the already committed AES-GCM ratchet/history without repeating package publication, consent, enrollment or Welcome setup. Concurrent automatic setup joins one in-flight operation.
- Already-read history is opened locally and freshly server-authorized before ciphertext paging finishes; it remains visible with an updating indicator. Sending stays disabled while synchronization is in progress. Refused authorization/storage reads erase visible text.
- Incoming socket pokes target their exact DM rather than rescanning every conversation. Recent chats are prepared at sign-in and on foreground/fallback recovery; incoming ciphertext is decrypted and sealed before opening the chat. Hidden phone tabs defer work until foreground recovery. Pokes during an active read/send are queued and drained, never overlapping ratchets or silently skipping a wake-up.
- Focused encryption regressions: 94 passed in each sign-in mode (188 total); edited-reader lint passed and preview compilation is clear. Eleven offline real-WASM Chromium groups passed on desktop and on a 411×850 touch/mobile-emulated browser, including retained concurrent reopening, zero repeated setup writes on warm/cold reopening, early saved-history display during a held delivery page, exact two-account ciphertext exchange and denied-authority cache clearing. The phone-emulated run is not a physical-device test.
- These are offline implementation checks, not real Internet Identity account acceptance or physical-phone latency/cost measurements. DEV deployment of this follow-up must be verified separately. Native Android/iOS encryption and PROD remain deferred.

## Validation and limits

### Two accounts on one device

- Separate browser profiles are not required when accounts take turns. A persistent browser retains distinct principal/deployment-scoped sealed device keys and chat ratchets; sign-out closes the old account's workers, connections and pending work without deleting its sealed records. A second account cannot unlock the first account's records.
- Added a real-WASM Chromium regression with only one account connection active at a time in the same page/origin/IndexedDB: alternate A/B setup without codes, recover an injected lost Welcome reply, then exchange and read back five exact encrypted messages across repeated account switches. Only two distinct enrollment signatures and one Welcome are created; established chats do not repeat package/consent setup.
- The full offline browser suite now has 12 groups. This is synthetic service-fixture evidence, not a live Internet Identity sign-in or a physical-phone test; live DEV acceptance remains unverified.
- Automatic setup no longer returns the laboratory setup code while awaiting consent/Welcome. Manual offline acceptance remains unchanged.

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

1. Use two existing DEV Internet Identity accounts on the normal DEV website. They may take turns in the **same persistent browser on one device**; separate persistent profiles are optional for simultaneous testing.
2. Both accounts must share the test club. Start a brand-new empty DM normally; do not add any URL parameters or exchange codes.
3. Keep both profiles open in Ignite. Confirm the encrypted status, send a distinctive Unicode message, reply and reopen both profiles.
4. Confirm both screens retain the exact messages and the canister stores ciphertext-only records. Check an unopened peer waits with no plaintext send.
5. Measure the approved cold/warm speed and matched ongoing resource gates before any broader/native/PROD release.

### Same-browser acceptance

1. Sign in as A and open a brand-new empty DM with B. Sign out normally, then sign in as B in the same browser and open that DM.
2. During initial setup, alternate back to A and B as needed until each has completed authenticated setup. The other account can be signed out; its published public package remains available. No codes or special addresses are used, and nothing is sent as plaintext while waiting.
3. Send as A, sign out, sign in as B, open the same DM and confirm the exact decrypted message; reply, switch back to A and verify the reply and retained history.
4. Do not clear site data or use disposable private browsing: stored sealed keys are required for history. Only one account is signed in at a time; two ordinary tabs share the browser's sign-in and are not independent accounts.
5. Confirm real DEV delivery and phone timing separately. These steps do not authorize native/PROD encryption or recover deleted browser keys.