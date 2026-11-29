# DEV encrypted screen connection — 29 November 2026

## Status

**Prepared, not live.** The ordinary DirectMessagePage is unchanged and does not import the private-chat workspace. Neither device enrollment nor ciphertext service release has been enabled. No deployment, controller, account, existing history, PROD or Supabase change was performed.

The existing compile-time service hold rejects live enrollment and ciphertext operations. Removing it simply to make the screen run would bypass the previously required authenticated-device acceptance. This request does not complete that acceptance.

## Connection prepared

- `EncryptedScreenSession` connects an already-initialized, exact-account/device/conversation-bound `DevEncryptedChat` to a subscribed screen view.
- `EncryptedDirectMessageThread` uses existing chat virtualization and design controls, an in-memory composer and ciphertext-only coordinator sends. It is an isolated thread candidate, not a new application route or a replacement for existing chats.
- Receiving text becomes visible only after the encrypted ratchet/history/cursor save and fresh authorization. Failed authorization or secure storage clears the screen's readable rows.
- Pending outgoing messages remain explicitly unconfirmed, including when restored from sealed state. Unknown delivery reconciles by exact readback; it never re-encrypts or retries a write automatically.
- No plaintext React Query/disk message cache, stored draft, AI recap, forwarding, attachments, scheduled-message or legacy send path is connected to this thread. Those features are held, not silently downgraded.
- The screen reads at most eight 32-record pages per refresh and prevents overlapping operations. Foreground/manual refresh is prepared; automatic socket delivery and real account lifecycle registration are not connected.

## Verification

- Eight screen-session regression cases cover bidirectional exact views, account/conversation isolation, denied reads, uncertain delivery readback, secure-save failures, missing receipts, close-during-read and UTF-8 bounds/concurrent sends.
- Existing coordinator, worker, sealed-state and typed-transport suites are rerun with these cases.
- The standalone Chromium runner now contains eight groups. Its additional group exchanges four messages in both directions through screen sessions, real OpenMLS WASM workers, sealed IndexedDB and the exact typed service-shaped ciphertext fixture. Both views agree; refresh does not resend.

**These are offline tests, not authenticated DEV accounts or real-screen browser acceptance.** The standalone diagnostic screenshot reports worker/session results; it is not evidence of the application chat screen being enabled.

## Required before Paul can test two accounts

1. Complete protected device-signing/state-key storage and owner-authenticated enrollment. The current worker interface restores existing snapshots; it does not yet perform authenticated setup.
2. Complete caller-authorized key-package publication/consumption, roster validation and encrypted Welcome orchestration. Existing canister storage has device package digests, not a complete package-exchange setup path.
3. Review and authorize a bounded DEV-only acceptance release of the server hold; retain all admission, device, revocation and destination checks.
4. Connect the ordinary DM page to the initialized encrypted thread only for consented new DEV DMs; reject legacy feature bypasses and close on authentication changes.
5. Test two existing owner-selected DEV Internet Identity accounts, which may use separate browser profiles on one physical device. Verify stored ciphertext and receiving-device readable text. Physical Android/iOS speed/recovery acceptance remains separate.

The current app cannot honestly claim encrypted live messages in either account yet.