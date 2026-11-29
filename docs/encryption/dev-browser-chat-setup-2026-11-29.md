# DEV browser encrypted-chat setup — 29 November 2026

## Honest status

The actual DirectMessagePage now has an explicit encrypted DEV entry. Browser key custody, worker enrollment signing, public setup-code exchange, both-owner consent, durable encrypted Welcome handling and the existing encrypted send/receive screen are connected in code.

**Live DEV has not been enabled or verified in this task.** The two owner-selected existing Internet Identity principals are still needed. Their restricted permission must be configured on the existing DEV messaging canister and the reviewed code/worker assets deployed through the existing DEV process. No live canister configuration, account mutation, new identity, private-key export, PROD, mainnet, Supabase or CI change was performed.

The explicit entry is the normal direct-conversation address with `?encrypted=1`. That parameter requests the test screen; it does not authorize encryption. Only the server's pinned DEV/two-account admission permission does that. Existing ordinary chat routes remain unchanged.

## Paul's setup steps, after the DEV deployment and permission are confirmed

1. Open two separate, persistent browser profiles on the same device. Sign in with the two **existing DEV Internet Identity accounts**, one per profile. Do not use two ordinary tabs sharing one profile, an email account, or an incognito profile whose keys will disappear when it closes.
2. Open the same **empty new direct conversation** in both profiles. Use that conversation's existing address with `?encrypted=1` added. Existing message history cannot be converted by this pilot.
3. In both profiles, press **Set up this browser**. Each shows its own **My browser setup code**. These codes contain public identity/key-package information, not private encryption keys or a backup secret.
4. Copy the first account's code into **Other account’s setup code** in the second profile and press **Connect encrypted chat**. Then copy the second account's code into that field in the first profile and press **Connect encrypted chat**.
5. Press **Check setup** in the second profile, then in the first, until both show the encrypted conversation. Send a short message from each account and confirm it appears in the other account. The implementation uses ICP socket pokes when available; otherwise a visible browser checks every 15 seconds. **Check encrypted messages** checks immediately.
6. Reload both profiles and send another message in both directions. Verify the same history reappears without duplicate messages or a new setup code.

If setup or delivery is unconfirmed, reopen/check it rather than resending. A lost reply is reconciled by exact readback, never automatic retransmission. Keep the profiles/browser storage: clearing it is loss of that browser's private-chat device, not a supported device replacement.

## Operator activation prerequisites

Use only the existing mapped DEV messaging service, existing governor/deployment identities and upgrade-only process. Preserve admission, removal fences, configuration and all data. No canister recreation/reinstall is required.

The permission requires all of:

- The canister is one of the pinned OpenCloud DEV messaging IDs and its configured identity authority is `h5lly-yyaaa-aaac5-aadqq-cai`.
- Existing effective account admission is enabled.
- `IGNITE_DEV_PRIVATE_CHAT_PILOT=1`.
- `IGNITE_DEV_PRIVATE_CHAT_ACCOUNT_A` and `IGNITE_DEV_PRIVATE_CHAT_ACCOUNT_B` are the two distinct owner-selected **DEV** principals. These are public account IDs, not private keys.
- The conversation has exactly those two current admitted, unblocked participants and starts empty.

These settings are captured as transient configuration on upgrade; configure through the existing authorized OpenCloud process and upgrade the existing service without altering admission. Check the engine's configuration capacity before adding settings. Source sync alone is not proof of live installation or these settings. Missing settings keep the test disabled; PROD IDs/identity and third accounts fail closed.

Read back the installed Candid and module/permission evidence before supplying the final test URL. This document does not authorize any PROD operation or general rollout.

## Browser storage and security limits

- AES-256-GCM storage keys are generated as nonextractable CryptoKeys and persisted through IndexedDB structured cloning. Exact sealed readback and successful decryption are verified before enrollment/publication.
- Vault operations reject retained records from another account and refuse operations after closure. Revision updates verify the original device scope and decrypt the prior sealed state with the supplied key before CAS, preventing accidental device or storage-key replacement.
- Cancellation is checked again after asynchronous cryptography and before writing; closing a vault aborts pending writes. Setup connections that finish opening after sign-out are immediately closed, not reused by the next account.
- This is origin-scoped browser storage, **not hardware-backed storage or protection against same-origin XSS**. It must not be described as a hardware secure enclave.
- OpenMLS signer/private package state is sealed before enrollment. Initial candidate state and the exact encrypted Welcome are sealed before publication; unknown replies reuse readback rather than generating replacements.
- The bootstrap signer snapshot is pruned after the encrypted ratchet is initialized. Missing initialized ratchet state refuses restoration from the stale bootstrap.
- This acceptance slice deliberately reserves one immutable enrollment package/device to one new DM and refuses replacement/additional browsers without the existing device approval protocol. General device-wide package replenishment and native storage remain held.
- No private signer, AES key or epoch state is exported to setup codes, logs, backups, canisters, administrators or Supabase. Existing personal-secret history-only recovery remains separate.
- The encrypted screen does not mount ordinary plaintext drafts, message caches, attachment/forwarding/scheduling or AI recap hooks. Stored messages are ciphertext; recipients see decrypted text only after sealed persistence and fresh authorization.
- Socket pokes contain conversation/sequence only and go to the two pinned session owners. No plaintext message notification/preview is added.
- No vetKeys call is added per setup message or chat message. Live speed/cost/phone acceptance remains unmeasured and is not certified by local checks.

## Checks completed

- 11 pinned Rust worker tests, including actual-signer enrollment proof and rejection of foreign account/authority/device payloads.
- 85 focused frontend tests in each sign-in mode (170 total), including the actual DM page boundary and retirement on account change/sign-out.
- Ten offline Chromium groups, including two actual OpenMLS workers with distinct signer/storage keys, nonextractable key persistence, verification of both enrollment signatures, public code exchange, both-owner setup, a lost Welcome reply with exact readback, bidirectional encrypted messages and reopening of stored browser state.
- The retained-record cross-account unlock was reproduced before the fix. Browser regressions now also reject foreign-account reads/unlocks, device/key replacement, stale CAS, closed operations and cancellation during asynchronous key sealing; failed saves preserve the acknowledged record.
- Compiled pure Motoko assertions verify the default-off DEV/two-account gate; messaging compiler/check/build and 17-contract drift pass. All generated contract syntax tests pass.

These use service-shaped offline fixtures, not signed-in DEV users. Actual DEV account admission, stored ciphertext readback and both-account screen acceptance remain required. Native/PROD release remains held.

Committed worker WASM SHA-256: `9b510b93fae2367b4346209383c1596fcdbff85ae8e1dacb13f8db09594e3ae8`.