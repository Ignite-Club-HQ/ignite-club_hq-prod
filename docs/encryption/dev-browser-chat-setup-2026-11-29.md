# DEV browser encrypted-chat setup — 29 November 2026

## Honest status

The actual DirectMessagePage now has an explicit encrypted DEV entry. Browser key custody, worker enrollment signing, public setup-code exchange, both-owner consent, durable encrypted Welcome handling and the existing encrypted send/receive screen are connected in code.

**DEV code, worker assets and both messaging groups are activated; actual signed-in ciphertext delivery remains unverified.** Paul approved eligibility for all currently admitted DEV Internet Identity accounts. The existing GitHub governor completed same-module, keep-memory reloads for G1 and G2 in run 46244815779 after corrected read-only check 46244726268 passed. Both groups read back the two chat flags enabled and the unchanged reviewed module. No member account/history mutation, new identity, private-key export, PROD, mainnet or Supabase change was made.

### Live deployment evidence

- The reviewed source commit `df5a4d982c464d9e4062ab428d383b1bdb4d7c80` is present in `Ignite-Club-HQ/ignite-club_hq-prod`.
- [DEV automatic deployment run 46242018886](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46242018886) reports successful gate, source build, backend and frontend jobs for that exact commit. Backend job: `141281563086`; frontend job: `141282091832`. These were not skipped.
- The live DEV website serves `DevEncryptedConversation-BRK3HtHE.js`, containing the protected vault closure guard, and `/assets/worker-5CEJgY-N.js`.
- The live worker's `/assets/ignite_dev_private_chat_mls_bg-DAKndJms.wasm` SHA-256 matches the tested committed bytes: `9b510b93fae2367b4346209383c1596fcdbff85ae8e1dacb13f8db09594e3ae8`.

This establishes deployment/asset availability, **not successful signed-in device setup or real ciphertext delivery**. The governor credential remains inside GitHub. The action synchronized and ran: [initial read-only check 46243511543](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46243511543) passed; [enable run 46243580482](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46243580482) stopped at G1 settings readback because OpenCloud sorted the two added flags, while the runner compared array order. The reply was known and the values matched; no reload was reached. [Read-only reconciliation 46243684596](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46243684596) passed and confirms G1 `chatFlagsEnabled=2/2`, G2 `0/2`, with both modules still `f13dd1368ccc7318ec54a19d39950f9851b0e22509b2a63fcb046552fb3bb9ad`. No automatic retry was issued.

The order-independent correction is now synchronized in commit `633f97b60cffe6f896384c3875879a196971dcb9`. [Source CI 46244341004](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46244341004), including the previously failing frontend product check, and [DEV deployment 46244340974](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46244340974) passed. Backend/build jobs were correctly skipped for this frontend-only fix, not counted as fresh backend deployment evidence.

[Corrected read-only check 46244726268](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46244726268) passed. [Governor enable 46244815779](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46244815779) then verified both groups' same-module reloads: G1 at 08:55:56 UTC and G2 at 08:56:34 UTC, both with `chatFlagsEnabled=2/2` and unchanged hash `f13dd1368ccc7318ec54a19d39950f9851b0e22509b2a63fcb046552fb3bb9ad`. Exact controller/settings/memory comparisons passed. The earlier partial failure above is historical, not the current activation state. Independent post-activation read-only check [46244985923](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46244985923) also passed for the same source commit.

**Real-account test blocker:** `lovable auth-session --json --self` refused because this project's backend is user-managed and Lovable cannot mint its member sessions. No two existing Internet Identity delegations are available in this sandbox. Playwright verified that the live DEV site opens `/auth` without page errors; that is not signed-in setup/send/decrypt acceptance. No credentials were requested, accounts created or synthetic relay treated as live evidence. Use the two persistent signed-in browser profiles and steps below to perform the still-required real test. Native/PROD release remains held.

The explicit entry is the normal direct-conversation address with `?encrypted=1`. That parameter requests the test screen; it does not authorize encryption. Only the server's pinned DEV configuration, current account admissions and exact conversation participants do that. Eligibility for all DEV accounts does not let anybody read someone else's DM. Existing ordinary chat routes remain unchanged.

## Paul's setup steps, after the DEV deployment and permission are confirmed

1. Open two separate, persistent browser profiles on the same device. Sign in with the two **existing DEV Internet Identity accounts**, one per profile. Do not use two ordinary tabs sharing one profile, an email account, or an incognito profile whose keys will disappear when it closes.
2. Open the same **empty new direct conversation** in both profiles. Use that conversation's existing address with `?encrypted=1` added. Existing message history cannot be converted by this pilot.
3. In both profiles, press **Set up this browser**. Each shows its own **My browser setup code**. These codes contain public identity/key-package information, not private encryption keys or a backup secret.
4. Copy the first account's code into **Other account’s setup code** in the second profile and press **Connect encrypted chat**. Then copy the second account's code into that field in the first profile and press **Connect encrypted chat**.
5. Press **Check setup** in the second profile, then in the first, until both show the encrypted conversation. Send a short message from each account and confirm it appears in the other account. The implementation uses ICP socket pokes when available; otherwise a visible browser checks every 15 seconds. **Check encrypted messages** checks immediately.
6. Reload both profiles and send another message in both directions. Verify the same history reappears without duplicate messages or a new setup code.

If setup or delivery is unconfirmed, reopen/check it rather than resending. A lost reply is reconciled by exact readback, never automatic retransmission. Keep the profiles/browser storage: clearing it is loss of that browser's private-chat device, not a supported device replacement.

## Operator activation prerequisites

The manual `[TEST] OpenCloud DEV encrypted chat activation` action provides the governor execution path. After the order-independent correction syncs, run `check` first, then `enable` with confirmation `ENABLE DEV ENCRYPTED CHATS` on `main`. It downloads the deployed artifact from run 46242018886, refuses either messaging canister if its installed hash differs, preflights both groups, merges only missing chat flags, and reloads exactly the same WASM with memory kept. It leaves controllers, admission, other settings, PROD and all other services unchanged. Capacity overflow and unknown replies stop; no automatic retry or removal of settings is allowed. Successful flags/reload readback alone will not prove member setup or delivery.

Use only the existing mapped DEV messaging service, existing governor/deployment identities and upgrade-only process. Preserve admission, removal fences, configuration and all data. No canister recreation/reinstall is required.

The permission requires all of:

- The canister is one of the pinned OpenCloud DEV messaging IDs and its configured identity authority is `h5lly-yyaaa-aaac5-aadqq-cai`.
- Existing effective account admission is enabled.
- `IGNITE_DEV_PRIVATE_CHAT_PILOT=1`.
- `IGNITE_DEV_PRIVATE_CHAT_ALL_ACCOUNTS=1`, explicitly permitting all currently admitted DEV accounts. The former `ACCOUNT_A`/`ACCOUNT_B` settings are no longer used; an old pilot flag alone cannot silently broaden eligibility.
- The caller is a current participant in an exact two-person DM; both participants are currently admitted and unblocked, enroll their own devices and consent, and the DM starts empty. A third eligible account remains forbidden from this DM.

These settings are captured as transient configuration on upgrade; configure through the existing authorized OpenCloud process and upgrade the existing service without altering admission. Check the engine's configuration capacity before adding settings. Source sync alone is not proof of live installation or these settings. Missing settings keep the test disabled; PROD IDs/identity, anonymous callers, denied accounts and nonparticipants fail closed. Existing storage/device quotas and one-DM-per-enrollment-package restrictions remain unchanged.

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
- 23 compiled pure Motoko assertions pass for the default-off DEV/all-admitted-accounts gate, both DEV groups, third-account eligibility for its own DM, and refusal of third-party access, duplicate/anonymous participants and three-person groups. Messaging check/build passes and the fresh `.mops/.build/messaging_domain.did` matches the reviewed contract after parameter-label/whitespace normalization. These policy assertions are not live admission evidence; frontend/worker byte contracts are unchanged by widening eligibility.

These use service-shaped offline fixtures, not signed-in DEV users. Actual DEV account admission, stored ciphertext readback and both-account screen acceptance remain required. Native/PROD release remains held.

Committed worker WASM SHA-256: `9b510b93fae2367b4346209383c1596fcdbff85ae8e1dacb13f8db09594e3ae8`.