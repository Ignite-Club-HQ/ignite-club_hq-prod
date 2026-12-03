# DEV encryption: minimum-change assessment

1 December 2026. **Assessment only; no new encryption architecture or capacity increase implemented. PROD unchanged.** The combined candidate remains isolated and unchanged in `.lovable/held/dev-encryption-multidevice-candidate.patch` (SHA-256 `8692fbf5f871aa34743fc335dafe71a4483a7a700a494c8279ef0ca492eda0aa`).

## Existing implementation: fresh validation

- **142 encryption regression tests passed in each mode**, email/default and ICP (17 files per run).
- **All eight compiled backend runtime modules passed:** devices, ciphertext, packages, renewal, activity, pilot gates, private names and participant deletion. The unchanged messaging actor and its migration chain also compile.
- **13 locked Rust cryptography tests passed.** One outdated test fixture omitted the existing optional generation field; it now supplies `None`. Only the test fixture changed, not production Rust, WASM or encryption behavior.
- **13 real-WASM verification groups passed on desktop Chromium and 13 on phone-shaped Chromium.** Coverage includes bidirectional messages, tamper/replay refusal, exact uncertain-send readback, reload/reopen, sealed IndexedDB, generation renewal and cancelled/confirmed device-vault replacement. Synthetic accounts and fixtures only; external requests were blocked.
- Source and policy checks preserve live global app-admin authorization plus exact DM participation for delete-for-everyone; ordinary participants delete only for themselves. Compiled policy tests do not verify the live cross-canister lookup for an authenticated member.

Existing Android Keystore/iOS Keychain integration is unchanged. Native-key unit tests mock the plugin; neither physical secure storage nor authenticated two-member recovery/deletion was exercised. Full-project type checks are not newly claimed by this assessment; their earlier passing evidence remains in the previous readiness report.

## Recommended minimum multi-device scope — awaiting approval

**Reuse generation renewal, rather than introduce online MLS membership-commit processing.** Support a bounded desktop/iOS/Android pilot: six devices total if both people use all three platforms. Keep exactly two human participants and distinct authorized device identities.

1. Connect the existing canonical signed additional-device challenge to a small approval experience on an already authorized device. Keep replacement a separate explicit action; abandoning approval must leave current devices working.
2. Extend the existing public-package mechanism from one package per human to device-bound packages. Preserve existing records and compatibility with two-device DMs; retain single-use packages, exact readback and existing custody.
3. Trigger existing same-conversation generation renewal only after a confirmed approved-roster change or revocation, never merely a registry revision change. Reuse generation CAS, existing sealed state, retained ciphertext and read-only historical access. Hold stale sends and reconcile uncertain delivery instead of rebinding ciphertext.
4. Extend existing fresh-group setup to add all other authorized device packages in **one** OpenMLS `add_members` operation, followed by the existing Welcome flow. Extend two-device checks to two humans with bounded unique approved devices; preserve both humans' consent, deterministic setup and server rechecks. Deliver matching generated contracts and updated clients together.

No receipt index, new message storage layout, sealed-history pagination, new canister, replacement protocol, administrator decryption key or copied live ratchet is required for this bounded feature.

**Complexity: medium, cross-layer security work—not a settings toggle.** Signed approval, device-bound packages and coordinated setup are the substantive changes. Online membership commits are materially larger because the current bridge deliberately rejects them. A reliable delivery-date estimate requires the first six-device initialization and native lifecycle checks; no calendar estimate is claimed.

### Genuine limitations and blockers

- The registry already supports eight approved active devices per account, but current DM setup still binds one device per person. Registry approval alone cannot enable concurrent messaging.
- A roster change can temporarily interrupt sending while fresh setup is completed. Existing owner-scoped spare packages do not guarantee setup for every offline device. The minimum pilot should use coordinated linking, not promise seamless offline linking.
- Newly approved devices obtain future-message access, not old decryption keys automatically. Existing devices retain their available historical keys; optional member-secret backup can restore covered history. No history recovery is possible after all usable keys and recovery secrets are lost.
- Sibling-device sends, simultaneous setup/revocation, lost replies and package-reservation races require dedicated tests. A two-device round trip is not six-device concurrency acceptance.
- Separate browser origins/profiles and native containers have separate storage even when the login identity matches. Old two-device-only clients require compatibility handling or an update; account login must never substitute for device approval.
- Physical iOS/Android key persistence and live authenticated acceptance remain genuine acceptance blockers. Codemagic debug jobs also select PROD; they are not DEV test jobs.

## Existing capacity: can it increase without redesign?

| Limit per messaging canister | Current meaning | Minimum-change assessment |
| --- | --- | --- |
| 128 encrypted sessions | Shared registry bound, not 128 per member or club | A modest increase is technically possible with the existing map. Example **256 is a test candidate only**, pending measured memory, cycles and upgrade headroom—not an approved safe limit. |
| 256 receipts | **Cumulative per conversation, including renewals**; record arrays are preserved | An increase such as **512 is a test candidate only**. Align frontend history/outbox bounds and validate encrypted-state size, recovery limits, array-scan/append cost and catch-up behavior. A backend-constant-only increase is insufficient. |
| 32 generations | Initial generation plus up to 31 renewals | A modest increase is technically possible, but backend, Rust scope validation, frontend validation and historical recovery must agree. Example **64 requires coordinated boundary and recovery testing**; do not increase blindly. |

The two DEV messaging canisters have independent bounds; their limits do not imply automatic DM load balancing. Do not sum their capacities as a guaranteed per-user allowance.

At 128 sessions × 256 receipts × 20 KiB maximum ciphertext, raw ciphertext alone is **640 MiB per canister**, before other messaging data and overhead. Doubling sessions or receipts doubles that bound to 1.25 GiB. At 1 KiB per ciphertext, the same baseline is approximately 32 MiB, before overhead. These are arithmetic bounds, not measured live consumption or cycle estimates.

Renewal archives metadata without duplicating the retained receipt array. Local encrypted state/recovery has a 4 MiB bound; 256 maximum-size 16 KiB plaintext messages already reach 4 MiB before protocol and serialization overhead. Receipt count therefore does not guarantee all payload sizes fit locally. Increasing counts alone cannot eliminate that constraint.

**Recommendation:** leave limits unchanged for the bounded multi-device proof. Then separately test a modest increase using current storage, worst-case payloads, late catch-up and upgrade checks. No measured safe new upper limit has been established; no storage redesign is proposed at this stage.

## Manual acceptance

For the current implementation: two authenticated DEV members in both messaging groups should verify new/existing DMs, refresh/logout, abandoned enrollment, confirmed replacement, preserved available history, ordinary delete-for-self, participant-admin delete-for-everyone and unauthorized rejection. Use disposable DMs for destructive checks.

After approving and implementing the bounded extension: repeat with desktop, physical iPhone and physical Android for both people; test all-to-all/sibling-device messaging, concurrent changes and revocation. Use an isolated local DEV copy and dedicated phones/emulators without the PROD app; update the local copy, run `npx cap sync`, and do not trigger or retarget PROD store workflows. Physical restart/background/upgrade key persistence cannot be signed off through browser emulation.

**Next decision:** approval of the bounded signed-linking plus existing-generation-renewal approach only. No further architecture, capacity, native configuration or deployment change has been made.