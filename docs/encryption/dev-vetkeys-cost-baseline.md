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

The replay assumes ten teams, 150 active accounts (149 native), a fixed random seed, and light, typical and busy mixes of active days and app restarts. It staggers sessions and warms the cache before starting the 30-day count. It reads the native bridge's requested delegation lifetime from source, currently eight days. When a delegation expires or a user explicitly logs out, the replay drops the native and memory caches. A restart drops the memory cache. Shared club names and the account DM key may be restored from the native cache while that same delegation is active. The replay models separate photo and individual-name requests and does not assume savings from backfill or egress optimisation.

| Scenario | Current DM-only architecture | Candidate DM-only | Future all-chat model with candidate cache |
| --- | ---: | ---: | ---: |
| Light | 1,219 keys / A$74–76 | 1,075 keys / A$66–68 | 1,318 keys / A$79–81 |
| Typical | 2,117 keys / A$121–123 | 1,479 keys / A$88–90 | 1,723 keys / A$101–103 |
| Busy | 3,390 keys / A$189–191 | 1,933 keys / A$112–114 | 2,232 keys / A$128–130 |

The amounts include modelled vetKeys billing, shared node rent and the photo egress allowance range, without other business costs. The default uses 25 clubs per engine and the previous ICP and AUD pricing inputs. The report includes paid counts by category, native cache hits, renewed sign-ins and photo capacity at the selected club count. Changing the command argument changes the hosting share and storage projection. The activity and cost figures are synthetic scenarios, not invoice or load-test evidence. The eight-day renewal boundary means one paid unlock per user per month overstates the current native cache's savings.

### DEV native cache acceptance

The candidate caches only the verified DM sign-in key and shared club-name keys on the supported native DEV build. It uses a separate OS storage slot with iCloud synchronisation disabled, the device-only passcode-set accessibility class on iOS, and Android Keystore-backed encryption. Native app state and the canister permissions still govern access. The slot is bound to the principal, exact deployment, pinned relay, key purpose and current Internet Identity delegation. Cache expiry is limited by that delegation and explicit logout or account switch clears the slot. Read errors, unsupported devices and missing keys use the ordinary authenticated relay. Existing biometric vault operations and browser memory paths retain their separate controls.

Rebuild the native shell with the isolated OpenCloud DEV frontend assets and sync the native dependencies before testing on phones. Check that a physical iOS and Android restart during the same active delegation restores a key and skips the paid relay call. Check a missing or corrupt key, new delegation, account switch, logout, and removed club or DM access. Exercise email sign-in and messaging separately. Group, team and club chat encryption is modelled only and remains outside this native cache release.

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

Use two Internet Identity accounts on separate fresh sessions. Leave **Encryption devices** untouched. Send and reply while one participant is offline, then sign in as that recipient to open the thread and react. Sign out, reopen on a different device, and check history. Schedule a message and cancel another. Check that a blocked, removed or unrelated account cannot retrieve a conversation wrap. Repeat on physical iOS and Android, and verify email sign-in and messaging separately.

The optional saved-device cache can be tested separately for protected name and photo keys and earlier device-protected DMs. The cost meter is independent of feature access.

Club, team, group, committee, custom and announcement chat encryption activation is deferred until after device acceptance. Live billing reconciliation remains separate from the synthetic replay.
