# OpenCloud DEV encryption cost baseline

The baseline measures paid key derivations with the existing encryption formats. It adds a meter to the PII relay on each of the two pinned OpenCloud DEV groups. The meter is inactive by default. No pilot club has been enrolled.

## What changed

- The inbox reads DM metadata without opening threads or deriving their keys. A thread can show its last opened or optimistically sent message for the current session. A thread without an available preview has a blank preview.
- Media lists and failed downloads no longer request a club photo key. Files marked with a separate encrypted audience use that audience directly. A completed photo-key request from a retired account session is discarded.
- Concurrent admin name reads that observe a rotation share its new key request. A stale ciphertext page cannot trigger another derivation once the newer generation is cached.
- DEV Internet Identity accounts can open **Encryption devices** from **Account & Privacy**. The pilot registry requires an eligible account and verified pilot-club membership. First-device setup offers an offline recovery code. Another device can submit a short-lived signed approval request, or recover with the previous code and save its replacement. Revocation and recovery advance the account generation.
- Users can stay trusted in memory or opt in to biometric-bound native storage or user-verified, device-bound browser WebAuthn PRF. The browser stores only sealed material and public credential metadata. The app verifies the device, current generation and BLS signature before restoring a saved key. Session and in-flight unlock memory retire when the account changes or signs out.
- DEV name, photo, and shared audience keys no longer use the unprotected local key cache. A verified saved device can restore AES-GCM-wrapped keys against current access checks. Existing PII ciphertext keeps its original format. Private per-file fallback keys stay in memory. PROD and email flows retain their existing paths.
- In the separately enabled DEV DM trial, the server verifies the exact two participants and their live account generations. The official SDK wraps one random audience key per epoch to the two accounts, including offline recipients. Web Crypto AES-GCM binds each DM and reaction to its conversation, epoch, record, purpose, author and revision. A device generation change requires a new epoch for new writes. Participants can obtain their historical wrap for a message that is still visible to them.
- The DM trial can queue a one-time encrypted send. The queue holds ciphertext and timing metadata. At delivery the owning messaging canister rechecks the audience and reuses the native DM write, notification and idempotency paths. A stale audience requires the author to encrypt and schedule again. No timers run for an empty queue.
- The existing DM format keeps its application-bound authenticated encryption through `@icp-sdk/vetkeys`. Native vetKeys DMs use a conversation-level key. An authorised participant can use a retained copy for that key’s ciphertext, so the conversation key does not provide the per-message forward secrecy of an MLS ratchet. Canister authorisation and ICP’s threshold key service govern future release. Canister upgrades and client publishing are part of this trust boundary. A compromised signed-in client can read content after unlock, and revocation cannot withdraw plaintext or keys already copied from a device. Photos and existing PII retain their current formats and cache policies. [DFINITY vetKeys skill](https://skills.internetcomputer.org/.well-known/skills/vetkeys/SKILL.md)

## Run a baseline on DEV

1. Verify the selected 10-team club’s ID and its owning `club_domain` using the DEV registry. List both `pii_access_control` canisters from `deploy/opencloud/dev.json`. Confirm the reviewed release is deployed before starting a window.
2. As the existing DEV governor, call `configure_vetkeys_cost_pilot(club, authority, first_day)` on both PII canisters using the same club ID, owning `club_domain` principal, and UTC day number (`floor(unixMilliseconds / 86400000)`). Choose the next UTC day so that the first day is complete. Repeat with identical arguments if a reply is lost. Verify both configurations with `read_vetkeys_cost_pilot(first_day, 1)` before the window starts.
3. Let the club use the app for 30 complete UTC days. Record active devices, relogins, cross-device sign-ins, name and photo use, and the share of direct and group messages without collecting message text or personal information. Keep test traffic, onboarding and migration work separate in the usage record.
4. From the reviewed `main` source, run the command below as the DEV governor. It reads both PII canisters through consensus, requires the same cohort and date window, and prints aggregate counts only. Read the results during the 62-day measurement window.

   ```sh
   GITHUB_REF_NAME=main GOVERNOR_PEM_FILE=/path/to/dev-governor.pem \
     node scripts/opencloud/dev-vetkeys-cost-readback.mjs YYYY-MM-DD
   ```

## Budget decision

The meter counts each paid submission once per key, including each key in a batch. It groups counts by feature including DM, names, photos, and other private files and records. Paid requests from verified pilot-club members are attributed to the cohort, even when a member uses the same account in another club. A cohort check that fails before a valid paid request is counted as unresolved attribution. An unsettled submission is counted conservatively. These two diagnostics can overlap, so each submission appears once in the upper bound. The relay counts a derivation it received even if closing authorisation stops the key from being released. Public-key calls and denials before paid submission are excluded. No account, record or key identifiers appear in the aggregate ledger.

Compare the 30-day count with the target of 94 derivations. Reconcile the count with the OpenCloud billing record and use the period’s actual rate and currency conversion to assess the **under A$5 recurring encryption** target. Add measured compute, storage, bandwidth and fixed hosting costs for the **A$20 total direct-cost** target. The count alone supplies neither invoice evidence nor rollout approval.

## Device acceptance on DEV

Trusted device enrollment and account-wrapped DMs are available to active Internet Identity accounts on the pinned DEV authorities across clubs. New DMs and reactions use account-wrapped encryption. Previously encrypted DM history remains readable. The protected cache for decrypted name and photo keys is available when a user saves and unlocks a supported trusted device. The cost meter can be configured separately and does not control feature access.

Use two participant accounts on separate devices. Verify first enrollment, approving a device from an existing trusted device, recovery-code replacement, and restoring a protected key after signing out. Send and reply with one participant offline. React, reopen both older and current messages, revoke a device, then confirm new writes use a fresh epoch. Schedule one message, cancel another, and rotate the audience before a third is due to check that delivery stops. Repeat on physical iOS and Android, and separately verify that email sign-in and messages continue without device prompts.

Club, team, group, committee, custom and announcement chat encryption activation is deferred until after device acceptance. A representative 30-day DEV window is still needed to verify recurring cost against billing.
