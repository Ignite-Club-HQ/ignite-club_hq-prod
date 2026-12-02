# OpenCloud DEV encryption cost baseline

The baseline measures paid key derivations with the existing encryption formats. It adds a meter to the PII relay on each of the two pinned OpenCloud DEV groups. The meter is inactive by default. No pilot club has been enrolled.

## What changed

- The inbox reads DM metadata without opening threads or deriving their keys. A thread can show its last opened or optimistically sent message for the current session. A thread without an available preview has a blank preview.
- Media lists and failed downloads no longer request a club photo key. Files marked with a separate encrypted audience use that audience directly. A completed photo-key request from a retired account session is discarded.
- Concurrent admin name reads that observe a rotation share its new key request. A stale ciphertext page cannot trigger another derivation once the newer generation is cached.
- DEV Internet Identity accounts can optionally open **Encryption devices** from **Account & Privacy**. First-device setup offers an offline recovery code. Another device can submit a short-lived signed approval request, or recover with the previous code and save its replacement. Revocation and recovery advance the account generation.
- Users can stay trusted in memory or opt in to biometric-bound native storage or user-verified, device-bound browser WebAuthn PRF. The browser stores only sealed material and public credential metadata. The app verifies the device, current generation and BLS signature before restoring a saved key. Session and in-flight unlock memory retire when the account changes or signs out.
- DEV name, photo, and shared audience keys no longer use the unprotected local key cache. A verified saved device can restore AES-GCM-wrapped keys against current access checks. Existing PII ciphertext keeps its original format. Private per-file fallback keys stay in memory. PROD and email flows retain their existing paths.
- New DEV DMs work after Internet Identity sign-in. The messaging canister verifies the two active participants. The official SDK wraps one random audience key per epoch to those two principals, including offline recipients. A separate DM-only vetKeys context on the base PII relay derives only the signed-in principal’s wrapping key. The app verifies it and reuses it across DMs in memory for that session. Sending, reopening and scrolling a DM reuse its epoch and require no per-message vetKeys derivation. The messaging canister gives each participant only their own wrap.
- DEV DMs can queue a one-time encrypted send. The queue holds ciphertext and timing metadata. At delivery the owning messaging canister rechecks the audience and reuses the native DM write, notification and idempotency paths. A stale audience requires the author to encrypt and schedule again. No timers run for an empty queue.
- Web Crypto AES-GCM binds each new DM and reaction to its conversation, epoch, record, purpose, author and revision. Earlier native vetKeys formats remain readable through their original key paths. The format previously guarded by a trusted device retains that condition for its own history. Native vetKeys DMs use a conversation-level key. An authorised participant can use a retained copy for that key’s ciphertext, so the conversation key does not provide the per-message forward secrecy of an MLS ratchet. Canister authorisation and ICP’s threshold key service govern future release. Canister upgrades and client publishing are part of this trust boundary. A compromised signed-in client can read content after unlock, and revocation cannot withdraw plaintext or keys already copied from a device. Photos and existing PII retain their current formats and cache policies. [DFINITY vetKeys skill](https://skills.internetcomputer.org/.well-known/skills/vetkeys/SKILL.md)

## Simulated 30-day club

Run the offline replay before a live measurement is available.

```sh
node scripts/opencloud/simulate-vetkeys-cost.mjs 25
node --test scripts/opencloud/simulate-vetkeys-cost.test.mjs
```

The replay assumes ten teams, 150 active accounts (149 native), a fixed seed, and light, typical and busy mixes of active days, app restarts, explicit logout and device reinstall. It staggers sessions and warms the cache for the delegation lifetime before the 30-day count. It reads the native bridge's requested lifetime from source, currently eight days. Renewal clears memory and delegation-scoped copies. The DEV PII prototype can reuse native copies through renewal for the same signed-in account. Logout and reinstall both clear that device's copies. The baseline keeps individual-name fallbacks as separate paid requests and assumes no savings from backfill or photo egress.

| Scenario | Current DM-only architecture | Prior delegation-only cache | DEV PII prototype, encrypted DMs | DEV PII prototype, future all-chat model |
| --- | ---: | ---: | ---: | ---: |
| Light | 1,219 keys / A$74–76 | 1,075 keys / A$66–68 | 517 keys / A$37–39 | 761 keys / A$50–52 |
| Typical | 2,118 keys / A$121.5–123.5 | 1,481 keys / A$88–90 | 724 keys / A$48–50 | 970 keys / A$61–63 |
| Busy | 3,391 keys / A$189–191 | 1,940 keys / A$112–114 | 999 keys / A$62–64 | 1,303 keys / A$78–80 |

The amounts include modelled vetKeys billing, shared node rent and photo bandwidth. The default uses 25 clubs per engine and the earlier ICP and AUD pricing inputs. Changing the command argument changes the hosting share and storage projection. The report includes paid counts by category, native cache hits, renewed sign-ins, device vault resets and photo capacity. The replay assumes one shared name and one shared photo audience per club, so more clubs or more restricted audiences per person can raise the estimates. It conservatively assigns no savings to the new own-name cache because the baseline groups individual-name requests together.

The typical DEV PII prototype avoids 757 paid requests compared with the earlier cache. Shared club names fall from 543 to 162 requests and club photos from 490 to 114. The 724 remaining requests include 298 DM unlocks and 150 individual-name requests. Achieving either budget target would require further changes. The reported costs use synthetic activity.

### Account recovery replay

| Typical 30-day window | Paid requests | Modelled direct cost |
| --- | ---: | ---: |
| Encrypted DMs and portable PII copies, initial month | 788 | A$51–53 |
| Encrypted DMs and portable PII copies, steady month | 263 | A$24–26 |
| Versioned PII and all chat types encrypted, initial month | 369 | A$29–31 |
| Versioned PII and all chat types encrypted, steady month | 130 | A$17–19 |

The first scenario includes ordinary paid PII derivations to create the portable copies. The steady forecast assumes supported native devices have already created those copies and staggers the 180-day account-key expiry. It still pays for individual-name fallbacks. The last two rows require a versioned format and complete migration, including individual names, plus an account-key path for desktop. No chat-type switch is part of this forecast. The typical steady forecast meets the A$20 model total after migration and still exceeds the 94-request encryption budget. Unsupported secure storage and browser sessions accounted for 69 of the 130 projected requests in that scenario, so device availability and browser behaviour materially affect the result.

### Versioned club PII rehearsal

The DEV-only candidate introduces independent key generations for shared club display names and newly uploaded gallery photos. The club authority computes the eligible roster from effective club grants and family membership. A club member with roster permission can publish recipient-encrypted copies of a random audience key. Each reader can retrieve only their own copy, while currently a member. A membership change invalidates the earlier generation for new writes. An authorised survivor can still open earlier content if they have a wrap for its generation.

Names are saved as owner-authored copies bound to exact encrypted original bytes. Existing original ciphertext stays readable through its existing grants. The photo candidate writes to `clubs/<club>/gallery-v2/`; its authenticated encryption binds club, path, uploader, and generation. The blob store verifies the uploader and current generation before finalizing a reserved-path upload. This path covers new club-wide gallery photos. Existing photos, team and competition galleries, private vault files, chat attachments, and videos use their existing routes during the rehearsal. Concurrent requests for the same account and key generation share one authorisation check. Once that request finishes, the next request checks access again.

The canisters require `IGNITE_DEV_VERSIONED_AUDIENCES=1` on the exact pinned DEV club, PII and media services. The isolated frontend artifact uses `OPENCLOUD_DEV_VERSIONED_PII_REHEARSAL=1` to opt into both versioned write paths. Normal DEV and PROD publishing do not enable those settings. A current roster-authorised member must publish the first generation and each replacement. When the canisters have enabled versioned names, they refuse shared-name writes from older clients. Use the candidate build during the rehearsal. New gallery uploads use the tagged route.

Run `frontend/scripts/test-versioned-club-pii-replica.mjs` in the disposable replica with the pinned Motoko compiler. Verify first publication, independent scopes, old-write rejection after membership removal, and exact ownership. Before rollout, repeat with rebuilt native apps and prove recovery after rotation when a roster manager is offline. Migrating existing photos, replacing remaining individual-name reads, and encrypting team, group and club messages are separate remaining changes. The A$17–18 projection requires those paths to be migrated and measured.

### DEV native cache acceptance

The DEV native prototype stores only verified vetKeys for shared club display names, the signed-in user's original display name and shared club photos for up to 30 days from derivation. It uses iOS Keychain's device-only passcode-set class and Android Keystore-backed encryption. The local copy is scoped to the installation, principal, exact DEV relay and audience. Each use requires a valid sign-in for that account. Club-name decryption continues to use a freshly authorised and scope-checked ciphertext response. A restored club-photo key requires a live membership check before the app will use it. The in-memory photo grant for that sign-in is reusable for up to 60 seconds, and a new photo-key unlock after that checks membership again. Denials stop reuse. Previously disclosed ciphertext and keys can outlive application access.

An explicit sign-out, an observed principal switch or clearing saved content removes a local reset marker before native deletion. The same signed-in account can reuse its independently scoped DM and PII recovery keys for up to 180 days after derivation. Conversation keys stay in memory, and the messaging canister supplies only the caller's authorised conversation wrap. The PII recovery key can open portable copies of the caller's own display-name key and authorised shared club-name and photo keys. The owning relay checks the original audience before returning or saving a copy. The SDK authenticates the copy and verifies the embedded vetKey against the original authority and input. A missing or invalid copy uses the ordinary authorised relay and can be saved on the new path.

The portable format protects the existing audience key. A removed member can no longer retrieve its copy from the canister, but a copy they already extracted can still open ciphertext written to that same original audience key. New-content rotation requires a versioned PII format and an authoritative audience revision. The deployment keeps legacy ciphertext and the existing browser and email paths.

Rebuild the native shell with the isolated OpenCloud DEV assets and sync native dependencies. On physical iOS and Android check a first name and photo unlock, cold restart, a different valid delegation for the same account, sign-out and account switch. Verify that an expired sign-in cannot restore a key, a cold offline open cannot bypass a canister access check, and removed members cannot unlock new club data. Check a device reset and a corrupt key, and exercise email sign-in and messaging separately. Check existing DMs in both delegation and logout cases. Group, team and club chat encryption is modelled only.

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

For a short tariff check after DEV installation, capture the reviewed console proxy funding and provider debit, run a fixed number of authenticated synthetic recovery requests in the isolated club, and reconcile their confirmed meter counts with the settled debit. Separate unrelated requests, proxy top-ups and ingress overhead. Use the observed charge and its currency for the replay. The funding state and a local replica verify wiring only.

Compare the 30-day count with the target of 94 derivations. Reconcile the count with the OpenCloud billing record and use the period’s actual rate and currency conversion to assess the **under A$5 recurring encryption** target. Add measured compute, storage, bandwidth and fixed hosting costs for the **A$20 total direct-cost** target. The count alone supplies neither invoice evidence nor rollout approval.

## Device acceptance on DEV

Use two Internet Identity accounts on separate fresh sessions. Leave **Encryption devices** untouched. Send and reply while one participant is offline, then sign in as that recipient to open the thread and react. Sign out, reopen on a different device, and check history. Schedule a message and cancel another. Check that a blocked, removed or unrelated account cannot retrieve a conversation wrap. Repeat on physical iOS and Android, and verify email sign-in and messaging separately.

The optional saved-device cache can be tested separately for protected name and photo keys and earlier device-protected DMs. The cost meter is independent of feature access.

Club, team, group, committee, custom and announcement chat encryption activation is deferred until after device acceptance. Live billing reconciliation remains separate from the synthetic replay.
