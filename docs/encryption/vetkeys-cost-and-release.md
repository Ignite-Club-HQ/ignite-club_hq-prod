# VetKeys costs and staged release

## Evidence from DEV and PROD source

The reviewed DEV (`main`, `7b820b32a`) and PROD (`prod`, `878b91456`) sources contain the same core encryption paths. Runtime settings and authority pins determine which paths are active. The existing PROD shared-chat release uses per-thread keys with authorized cache reuse. DEV additionally has account-wrapped DMs, portable copies for shared threads, names and photos, and the device-protected account recovery cache. The isolated versioned-audience rehearsal covers club display names and new club-wide gallery uploads. It leaves existing gallery photos and other media formats on their original readers. Public-key verification and authorization checks are excluded from paid derivation counts. [DEV baseline](dev-vetkeys-cost-baseline.md) · [PROD shared chat](prod-shared-chat.md)

This candidate removes speculative DM page unlocks from the inbox and conversation prefetch. It checks authorization before unlocking the account key for a DM history wrap. In-app previews use previously unlocked keys after an authorized message read. DMs also require the matching conversation to be open. The notification list can look up the exact sender without unlocking its message body. Club-name reads request a shared key only after an authorized response contains matching shared ciphertext. An authorized legacy name remains readable when no shared copy exists. Existing native push previews use their separate delivery path. The changes retain historical formats and the existing activation controls.

Disposable DEV and PROD-configured replicas passed encrypted DM history, participant checks, revocation and shared-chat checks. The DEV rehearsal also passed versioned name and gallery authorization, independent epochs and stale-write rejection. These results use synthetic accounts and local replicas.

## Follow-up on unnecessary reads

Scheduled message lists now apply the requested thread and status filters before opening encrypted bodies. A lookup of a scheduled message's owning club uses metadata only. The notification queue remains the authority for which rows an author can read.

The shared-chat inbox can warm the newest encrypted preview per chat category. In a pinned OpenCloud DEV build, that preview can use a session key or a verified device key after a fresh audience check. A miss leaves the encrypted preview placeholder. Opening the conversation can still recover the portable copy or request an authorised key. This keeps paid derivations and paid recovery-root unlocks out of DEV inbox preview reads. [Inbox preview source](../../frontend/src/live/features/messaging.ts) · [Native preview and recovery tests](../../frontend/src/live/nativeChatKeyCache.test.ts).

The pinned SDK attaches 26,153,846,153 cycles to a direct derivation call. The staged OpenCloud proxy request specifies 30 billion cycles per derivation. Compare both as request assumptions and use settled provider usage to establish the charge. Neither request amount identifies how much of a funding top-up was consumed. [Proxy request](../../backend/pii_access_control/src/EngineVetKd.mo).

## Offline cold and returning device replay

The Production-mode shared-chat replay uses synthetic accounts, the vetKeys SDK and mocked iOS and Android vaults. It counts calls to the mocked derivation endpoint. [Replay and device isolation tests](../../frontend/src/live/nativeChatKeyCache.test.ts).

| Action for one shared conversation and key generation | Additional derivations |
| --- | ---: |
| Read encrypted inbox metadata | 0 |
| Open the first preview on a cold device | 1 |
| Open that thread after its preview | 0 |
| Restart with the stored delegation and saved key | 0 |
| Renew the delegation and reopen with the saved key | 0 |
| Open after the 30-day saved key expires | 1 |
| Open a message under a new audience generation | 1 |

The cache stress replay started one unlock, opened 64 other key scopes and requested the original key again. Before the change, cache eviction caused a second request for that scope. Shared chats and DMs now track pending unlocks separately from the completed key cache. Account retirement discards pending and completed keys, and DM access changes retire the affected conversation. The local replays verify request counts and preserve the existing authorisation checks. Measured cache misses and settled debits are still required to translate this into recurring savings. [Shared chat tests](../../frontend/src/live/threadEncryption.test.ts) · [DM cache tests](../../frontend/src/live/privateChat/vetkeysDmCache.test.ts).

## Combined recovery launch comparison

Run the offline comparison with a rental and derivation price assumption. It uses the same synthetic activity for each option and distinguishes the first month from a month following a full recovery-key warm-up. The one-, three- and five-team cases use 50 clubs by default and calculate the publisher eCPM or displayed impressions needed for 125% recovery of vetKeys and rental. Storage, bandwidth and other expenses require their own inputs in the wider business forecast.

```sh
node scripts/opencloud/launch-recovery-comparison.mjs --engine-aud 250 --key-aud 0.05 --clubs 50
```

- The native cache case uses separate keys for direct, team, group and club messages and simulates the current per-scope cache policy.
- The DEV portable recovery case uses the account wrapping key for new DMs and restores authenticated copies of existing shared name and photo keys. Native team, group and club chat retain their current per-thread keys.
- The versioned cases model shared names and either half or all gallery reads on the new format. Older gallery traffic and fresh individual name reads retain their original key costs. The half-coverage case represents a mixture of legacy files and new uploads.
- The native-thread-only comparison keeps the existing portable name and gallery formats. The combined comparison also assumes versioned club names and full versioned gallery coverage. Each uses the same trace, including individual-name fallbacks. Adoption, cache misses, key rotation and actual vetKeys charges still need measurement before release.

The isolated rollout test checks a retained member's legacy photo after a new gallery epoch, checks earlier versioned access for the retained member and rejects a removed member's fresh access. It uses disposable replicas and synthetic data. [Replica fixture](../../frontend/scripts/test-versioned-club-pii-replica.mjs) · [Comparison implementation](../../scripts/opencloud/launch-recovery-comparison.mjs).

### Offline native shared-thread recovery

OpenCloud DEV Codemagic debug builds for iOS and Android include native shared-thread recovery by default. Set `OPENCLOUD_DEV_NATIVE_THREAD_RECOVERY_REHEARSAL=0` to disable it for a debug build. The artifact builder requires encrypted threads and chat key reuse to be enabled. The app also requires a pinned DEV target and a valid delegated session. The normal device vault is checked first. After a device-vault miss the existing relay authorises the account's encrypted copy for the exact thread and audience generation. The client verifies the recovered key with the same SDK and puts it back in the native vault. A refused copy remains a refusal. A missing or unverifiable copy uses the normal authorised derivation.

The platform fixtures measured three thread derivations and one account derivation on first visit to three scopes, one account derivation and zero thread derivations on a fresh device, and zero derivations when the account recovery key was already stored. The disposable replica retested a stored message from before audience rotation, isolated copies by account, denied a removed member and confirmed zero metered derivations for reading and writing the existing encrypted copy. These checks measure synthetic client requests and local canister metering. The monthly scenario still depends on activity, copy retention, device availability and the settled per-request charge. [Native client tests](../../frontend/src/live/nativeChatKeyCache.test.ts) · [Disposable canister test](../../frontend/scripts/test-vetkeys-dm-replica.mjs).

The typical replay estimates **47.5 steady-state derivations per active team** with native shared-thread recovery and existing portable names/gallery, versus 87.5 with portable names/gallery alone or 103.9 with the native cache baseline. Full versioned coverage lowers the steady-state estimate to 46.2. It makes a larger difference in the cold month, where the rehearsal cases estimate 129.3 derivations with existing formats and 98.9 with full versioned coverage. The replay leaves individual-name activity in place and assigns no recurring savings to the name changes below until row-level demand can be measured in aggregate.

### Name derivation savings

- Overlapping original adult-name fallbacks share an ongoing key request only after each caller has read its authorised ciphertext. Reuse is limited to the same identity, relay, audience, profile revision and exact set of subjects. A settled key request is discarded. The existing authorised display cache still checks the exact ciphertext before using a previously decrypted name.
- An owner filling missing adult club-name copies can reuse their already unlocked original key. The canister still checks the expected original ciphertext on each create-only write. Up to four missing copies can be saved concurrently so transient retries for one club do not block the others.
- Shared club child-name keys can use the pinned DEV native device vault after a new delegation. Restoring a key verifies the IBE identity and performs a fresh club audience check, with an in-memory access lease of at most 60 seconds. A denial ends the read. A missing or invalid saved key can still use the authorised derivation path.
- Legacy child names can reuse an individual key on pinned DEV iOS and Android clients after the canister returns that exact record in a fresh authorised read. The device vault verifies the key against the original IBE identity, isolates these keys from shared keys, and clears them with the existing sign-out and clear-downloaded-content paths. A missing or invalid key uses ordinary authorised derivation. Keep the original format and grants for these records. One child may be visible through a team, guardian, or explicit reader grant while the club-wide key is available to a broader audience.
- Keep the published `key_1` management charge and the OpenCloud proxy's requested cycle budget as two cost estimates until a same-window settled usage line is available. A funding top-up or node-rental line does not establish a per-key tariff. [ICP vetKeys pricing](https://docs.internetcomputer.org/references/cycle-costs/#vetkeys) · [Billing reconciliation](../free-plan-break-even-pilot.md#close-the-infrastructure-window).

### Offline verification at 90 displayed ads

Local fixtures count one requested key when two authorised adult roster readers need the same missing-copy name at the same time. For one legacy child name across two visits with the in-memory cache reset, the control requests two keys and the DEV vault path requests one. Each reader still needs an authorised ciphertext response. A denied read requests zero keys. [Adult roster fixtures](../../frontend/src/live/privateProfileNames.test.ts) · [Child roster fixtures](../../frontend/src/live/piiVetKeys.nativePhotos.test.ts) · [Ciphertext access checks](../../frontend/src/live/features/vaultLegacyChildNames.test.ts).

The DEV wrapping-key vault previously queued all storage calls together under a 1.5-second read budget. A stalled roster operation could make a valid DM or private-data recovery key look unavailable. Separate vault queues retain ordering for each store. Clearing stored content invalidates pending results and prevents queued writes from recreating a cleared store. In a fixture with a blocked roster read, both saved account keys restore after renewal with zero paid requests. A new device, expired keys, storage failures and sign-out can still require a fresh authorised derivation. [Native vault implementation](../../frontend/src/live/devNativeVetKeyCache.ts) · [Recovery fixture](../../frontend/src/live/nativeChatKeyCache.test.ts).

Rerun the typical warmed DEV case with 50 clubs, five active teams each, one A$150 Nano, 12 distinct eligible adults per team and A$2 publisher eCPM.

```sh
node scripts/opencloud/launch-recovery-comparison.mjs --engine-aud 150 --clubs 50 \
  --eligible-adults 12 --ads-per-adult 90 --ecpm-aud 2
```

Select `typical`, `steady` and `nativeThreadCopiesOnly`. This gives A$540 monthly ad revenue and a loss of A$237–A$330 before storage, bandwidth and onboarding, using the two request-price assumptions. Running again with `--individual-name-hit-rate 0.5` changes the forecast from 47.5 to 40 paid derivations per active team and the loss to A$138–A$216. The 50% case represents one avoided paid read in every two modeled individual-name requests. The roster fixtures show how that can happen. Cohort-wide reuse, inbox-only cold reads and native storage contention are still unmeasured, so the baseline assigns them zero savings. The preview and recovery fixes remain outside both monthly estimates.

## Monthly USD sensitivity by plan

The typical synthetic trace models 150 active accounts across ten active teams. The table scales recurring derivations and egress with active teams and splits the model's US$160–180 monthly engine budget across 25 clubs. The upgrade column doubles the engine budget with the same occupancy. Those budgets are assumptions from the existing replay and the upgrade sensitivity, with no provider quote. Use the commands below with Node.js 24 to vary activity, engine budget and occupancy. Annual revenue is the upfront catalog price divided by 12. Infrastructure contribution subtracts the modeled costs for existing DM and PII paths from revenue. Figures exclude payment or store fees, taxes, labor and unmetered infrastructure. Treat the partial cost as a lower-scope estimate.

| Plan | Active teams | Monthly revenue | Annual revenue / month | Existing DM + PII cost | 50% active teams | Upgraded engine | Monthly contribution | Annual contribution / month |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ignite Free | 1 | 0.00 | 0.00 | 13.83–14.68 | 13.83–14.68 | 20.23–21.88 | -14.68–-13.83 | -14.68–-13.83 |
| Team Pro | 1 | 15.00 | 13.25 | 13.83–14.68 | 13.83–14.68 | 20.23–21.88 | 0.32–1.17 | -1.43–-0.58 |
| Team Football Pro | 1 | 20.00 | 18.25 | 13.83–14.68 | 13.83–14.68 | 20.23–21.88 | 5.32–6.17 | 3.57–4.42 |
| Ignite Pro Bronze | 3 | 45.00 | 41.58 | 28.69–29.65 | 21.26–22.17 | 35.09–36.85 | 15.35–16.31 | 11.93–12.89 |
| Ignite Pro Silver | 5 | 65.00 | 58.25 | 43.55–44.62 | 28.69–29.65 | 49.95–51.82 | 20.38–21.45 | 13.63–14.70 |
| Ignite Pro Gold | 10 | 110.00 | 99.92 | 80.69–82.03 | 43.55–44.62 | 87.09–89.23 | 27.97–29.31 | 17.89–19.23 |
| Ignite Pro Platinum | 20 | 210.00 | 191.58 | 154.98–156.86 | 80.69–82.03 | 161.38–164.06 | 53.14–55.02 | 34.72–36.60 |
| Ignite Pro Platinum + 5 seats | 25 | 260.00 | 241.58 | 192.13–194.28 | 102.98–104.48 | 198.53–201.48 | 65.72–67.87 | 47.30–49.45 |
| Ignite Football Pro Bronze | 3 | 60.00 | 54.08 | 28.69–29.65 | 21.26–22.17 | 35.09–36.85 | 30.35–31.31 | 24.43–25.39 |
| Ignite Football Pro Silver | 5 | 85.00 | 74.92 | 43.55–44.62 | 28.69–29.65 | 49.95–51.82 | 40.38–41.45 | 30.30–31.37 |
| Ignite Football Pro Gold | 10 | 140.00 | 124.92 | 80.69–82.03 | 43.55–44.62 | 87.09–89.23 | 57.97–59.31 | 42.89–44.23 |
| Ignite Football Pro Platinum | 20 | 260.00 | 233.25 | 154.98–156.86 | 80.69–82.03 | 161.38–164.06 | 103.14–105.02 | 76.39–78.27 |
| Ignite Football Pro Platinum + 5 seats | 25 | 335.00 | 308.25 | 192.13–194.28 | 102.98–104.48 | 198.53–201.48 | 140.72–142.87 | 113.97–116.12 |

One-team plans have the same modeled activity because there are no measured usage differences by subscription. The catalog media limits are 250 MiB on Free, 1 GiB for a team subscription and 3 GiB for a club subscription. The model applies the same egress assumption per active team across plans. A Team plan's revenue applies to one team, and the model counts one share of hosting when it is the only paid team. The base Club tiers use 3, 5, 10 and 20 active teams, with five additional paid teams shown for each Platinum product. Football subscriptions add product capabilities without evidence of a separate vetKeys tariff.

## Cost by feature

| Feature | What the model or meter can attribute |
| --- | --- |
| DMs | Synthetic baseline has 298 paid requests per typical ten-team club using the earlier native cache with portable PII. DEV steady recovery moves DM cost into its own account recovery bin. The DEV meter has a direct-message bin. |
| Team chat | Included in shared-thread activity forecasts. Actual team-only count unavailable in the current shared-thread bin. |
| Club and group chat | Included in the same shared-thread bin. An actual count split by team, club and group scope requires additional authoritative meter labels. |
| Photos | The earlier native cache with portable PII models 114 club-photo requests. DEV steady recovery combines some photo and name requests in the PII recovery bin. Club photos have their own paid meter bin. |
| Adult names | Shared club-name requests are measured together. The earlier synthetic model includes 162 shared name and 150 individual name calls, across name types. A separate adult-name figure is unavailable. |
| Child names | Individual and scoped name meter bins are shared with other names. A separate child-name figure is unavailable. |
| Other encrypted media and records | Separate meter bins exist. Actual costs and a synthetic workload for these records are unavailable. |

For the same typical ten-team club, the earlier replay models 2,118 paid calls with existing DM and PII paths, 788 in the first month of portable recovery and 263 in a steady recovery month. Its future versioned migration forecast models 130 calls across all chat types using shared recovery. At the modeled rate of about US$0.035 per call, the ten-team direct monthly costs including hosting and egress are US$80.69–82.03 for the existing paths, US$34.04–35.38 in the first recovery month, US$15.63–16.97 with steady recovery and US$10.96–12.30 after full migration. The future scenario still exceeds the 94-call budget in the earlier brief. Those rates and counts cannot establish realized savings. A 30-day meter readback and isolated provider debit for that same UTC window are required. The existing cohort counts activity by verified pilot member across the two pinned DEV relays and includes unresolved and unsettled requests conservatively. It cannot assign shared recovery to individual features or establish a club's own share of cross-club activity. Bind the exported cohort to its verified plan using an operator record for the same dates. Keep user, device and record identifiers outside the workbook.

```sh
node scripts/opencloud/vetkeys-profitability.mjs
node scripts/opencloud/vetkeys-profitability.mjs --active-share=0.5 --clubs-per-engine=12 --engine-multiplier=2 --usage=busy
node scripts/opencloud/vetkeys-profitability.mjs --meter=dev-meter.json --bill=settled-debit.json
node --test scripts/vetkeys-profitability.test.mjs scripts/opencloud/{simulate-vetkeys-cost,dev-vetkeys-cost-readback}.test.mjs
```

The bill input requires `startUtc`, `days` (30), `currency` (`USD`), `settledVetKeysUsd` and a non-sensitive `evidence` reference. First isolate settled key charges from top-ups, other requests and overhead. Record any currency conversion in the evidence. The report exposes an observed rate only for fully attributed and settled submissions. None were available for this report.

## DEV acceptance and release sequence

1. Validate the two branches independently. For subscription enforcement, exercise actual ICP and Supabase DEV writes through create, duplicate, restore, rollover, import and the plugin/API. Use Free, Team Pro, each club tier, expiry, active trials, overrides and an already over-limit club. Confirm the app links administrators to club upgrade and that restoring a whole club respects capacity when teams are included. Keep the Supabase migration under the project's DEV and PROD migration approval workflow.
2. Validate the paid-free preview path against the existing DEV candidate. With two Internet Identity accounts on physical iOS, Android and web, test offline peer delivery, opening a cold history, cached preview, busy inbox, sign-out, account switch, delegation renewal, reinstall, reapproval and expired or corrupt recovery. Check email and older native clients. Verify that removed or blocked accounts cannot fetch newly authorized content, and that surviving members can decrypt their earlier history. Capture aggregate paid derivation counts before and after each scenario.
3. Rehearse upgraded readers before any versioned writes. Use the same authority pins and recorded vetKD key name. Validate that each new record is version-tagged and bound to the current membership generation. Confirm existing ciphertext remains readable through its original authority. Rehearse account deletion, membership rotation, unsupported devices and recovery when the roster manager is offline. Record any individual-name fallback where an authorized shared copy is absent. Leave old-client writers compatible until all supported clients can read and write the new formats.
4. Measure the current and candidate paths on the verified DEV cohort and reconcile settled charges. Keep onboarding and migration activity separate from steady state. Review engine tenancy, storage and bandwidth alongside the key charges.
5. Prepare PROD from verified artifacts with previous client assets, exact canister module hashes, key authority readbacks and a recovery checkpoint. Obtain explicit release approval after the DEV and financial evidence is complete. Apply readers first, verify existing history on both groups, then permit new writes in a limited cohort. Keep historical readers through rollback. If a reader fails, stop new writes and restore the previously verified assets while retaining a reader for any new ciphertext. If the quota trigger causes an entitlement regression, use an approved forward migration that removes the trigger and check subscription and team inventory before reopening writes. Never reinstall an encryption authority as a rollback.

Live DEV, physical devices, production migration of existing media, cross-scope cost attribution and provider billing remain open.
