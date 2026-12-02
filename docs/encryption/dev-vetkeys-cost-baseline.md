# OpenCloud DEV encryption cost baseline

The baseline measures paid key derivations with the existing encryption formats. It adds a meter to the PII relay on each of the two pinned OpenCloud DEV groups. The meter is inactive by default. No pilot club has been enrolled.

## What changed

- The inbox reads DM metadata without opening threads or deriving their keys. A thread can show its last opened or optimistically sent message for the current session. A thread without an available preview has a blank preview.
- Media lists and failed downloads no longer request a club photo key. Files marked with a separate encrypted audience use that audience directly. A completed photo-key request from a retired account session is discarded.
- Concurrent admin name reads that observe a rotation share its new key request. A stale ciphertext page cannot trigger another derivation once the newer generation is cached.
- The existing identity canister has a disabled DEV device registry. Once activated, it requires an eligible account and pilot membership. A signed proof from a trusted device or a one-time recovery key authorises adding or replacing devices. Revocation and recovery advance the account generation. The primary DEV PII relay verifies that authorisation before and after a paid account derivation. Proofs are bound to the account, transport key, generation, counter, and expiry. This backend path is held while the client and audience epoch rules are completed.
- The DEV client can coalesce requests for the same account generation and retire cached requests on sign-out or account switch. Its device vault uses biometric-bound native storage or user-verified, device-bound browser WebAuthn PRF with AES-GCM. The browser stores only sealed material and public credential metadata. A saved account key is restored only after checking the current device, generation and BLS signature. Unsupported devices need an app-level memory-only enrollment flow before rollout.
- The content codec uses the official SDK to wrap a random audience key to each offline recipient. Web Crypto AES-GCM binds each ciphertext to the environment, authority, audience, epoch, record, purpose, author and revision. Publication and read access still need server-side roster validation and audience epochs tied to membership and revocation. No current message, name, or media path uses this codec.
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

The baseline leaves work for the encrypted thread rollout. The device enrollment and recovery screens, server-side audience publication and rotation, history entitlements, encrypted scheduled posts, and conversion of name and photo key storage still require integration and cross-device validation. Run another full measurement window with those features enabled before claiming the app-wide cost target.
