# OpenCloud account deletion: DEV acceptance and permanent-removal readiness

## Scope and current result

Recoverable administrator deletion remains the default. It holds the account Suspended and retains the account, aliases, encrypted profile reference, avatar reference, roles, family links and shared content. Restore returns the prior status, including Suspended. No live account has been deleted or restored by this work. No PROD configuration, controller, routing or release flag has been changed.

Permanent deletion is **not commissioned** on OpenCloud. This is not resolved by setting `IGNITE_BOUND_DELETION_RELEASE=1`: `deferred_account_operations_clear` also refuses engine admission-only mode or ordinary-member-access mode. The OpenCloud stagers intentionally pin infrastructure removal off. Admission receipts and the 24 member readers/28 receiver admission checks establish ordinary access, not destructive authority, receiver drain or recovery readiness.

## In-app deletion requests

On OpenCloud, Account & Privacy submits the signed-in member’s request to the environment’s existing ICP admin feedback queue. The member supplies a contact email for the outcome and receives a request reference. Repeating submission while a case is open returns the same receipt. A request keeps the account active while the case is reviewed.

The privacy inbox owner reviews **Platform Admin → Manage Feedback** for items labelled **Privacy**, records the reference in the restricted privacy case record and replies using `privacy@igniteclubhq.app`. Keep the request open while any store, club record or erasure step is unresolved. Close the request after verifying the outcome and communicating it to the requester. Closing removes the contact email from the app’s active queue and retains the reference and status for follow-up under the case retention schedule. The existing mailbox remains available for people who cannot sign in. The form does not send an email automatically.

When the updated insights canister and frontend are available in hosted DEV, submit from a synthetic member, retry for the same receipt, and read it again after reload. Confirm an unrelated user cannot read it. With a platform-admin session, verify the request appears in Manage Feedback. Simulate the outcome and close the synthetic case without sending an external email or changing a member’s account. Verify the email disappears from the active queue and the member can read the closed status. This tests intake separately from the permanent-deletion procedure below.

## Corrections in this follow-up

- Administrator engine erasure refuses before any club membership change when no revision-pinned deletion inventory is available. Both DEV and PROD use the same check, selected by the target's engine kind, not a hardcoded principal.
- When grouped discovery succeeds, identity preparation must succeed before any club membership revocation. An admission-only refusal retains all memberships and never enters legacy erasure.
- Restore now also refuses pending unlink and private-name coordination, in addition to deletion tickets and removal intents, without removing the recoverable marker.
- The admission-only refusal is translated to a plain-English unavailable-permanent-deletion outcome.
- Regression coverage includes backend record preservation, retained recovery markers, closed erasure, both engine environments, lost settlement responses, UI default recoverable deletion, cancellation, restore and exact typed permanent confirmation.

## DEV acceptance procedure — dedicated test account only

Use the existing DEV site and Internet Identity admin account. A valid delegated admin session and an owner-selected disposable **DEV** account are required; this sandbox cannot mint that session. Never substitute an existing member or PROD account.

1. Before deletion, record the test account's ID, original status, aliases, profile/name/photo visibility and existing club/team roles. Use a separate unaffected member as a control. Do not create or modify real-member content for this check.
2. Select the bin action in Current accounts. Cancel once and verify no change. Confirm on the second attempt.
3. Refresh User Management. Verify the account is in Deleted accounts, original name remains resolvable, original roles remain recorded, and the test account's next authenticated load refuses ordinary access. This is next-load admission denial, not remote destruction of a delegation or cached keys.
4. Verify the control member and shared club content/results are unchanged.
5. Restore the exact test account. Refresh and verify original status and roles, sign-in/member read access and the original encrypted name/photo. A previously Suspended account must remain Suspended after restore.
6. On a soft-deleted disposable test account only, exercise the permanent dialog: cancellation and non-exact confirmation must not send erasure. If exact confirmation is exercised while admission-only mode is installed, require refusal before membership changes and confirm Restore still works. Do not retry automatically on an uncertain response.
7. Record deployed commit/module provenance and results. Source/unit tests do not certify this live flow.

## Permanent-deletion commissioning: held prerequisites

No executable flag-setting command is provided because there is not yet an accepted OpenCloud destructive commissioning path. Preparing such a path requires a separate reviewed change, not removal of the current denial:

1. Reuse governor-authorized full removal inventory and existing immutable registry bindings, but validate **all removal targets**, original PII/media authorities, module/lifecycle evidence and environment-specific principals independently of admission reader counts.
2. Establish the existing independently signed protection/witness and durable external journal requirements through supported engine evidence. OpenCloud's mainnet-history incompatibility must be resolved without accepting empty, fabricated or locally restored evidence as removal authority.
3. Demonstrate authenticated persistent receiver fencing/drain and stale-callback refusal across every frozen target, preserving shared club records, results, unrelated members and original encryption authorities.
4. Verify exact-target preparation, commit, cancellation, interrupted readback, journal durability and settlement on disposable DEV accounts. A pre-commit cancellation releases the reservation only; it cannot restore already revoked memberships. A lost commit/settlement response requires independent state readback, not an automatic new deletion.
5. Keep account recovery, global rehearsal, group opening and routing changes separately disabled. Do not change existing admission-only build settings merely to get erasure past a refusal.
6. Only after DEV acceptance and explicit review may a supported removal-only release be enabled for DEV. PROD follows normal reviewed main-to-prod code promotion and separate owner-approved commissioning; no copying DEV data, receipts or identity pins.

The existing admin action removes sign-in/profile authority and club membership while retaining shared content. It is not proof that all personal ciphertext, historical records or device-cached media have been purged; do not describe it as comprehensive personal-data erasure without additional verified cleanup.

## Validation evidence

- Final full identity service suite: **278 passed**, zero failures, including five new lifecycle regression cases.
- Focused frontend suite: **21 passed in ICP mode** and **21 passed in email mode**, including exact-account UI actions and both DEV/PROD pre-erasure refusals.
- Existing OpenCloud commissioning policy/runner tests: **21 passed**, zero failures; existing admission-only and resume rules remain intact.
- Candid drift: **17 active contracts passed**; no canister interface, stable-memory layout or environment configuration changed.
- Preview log reports **build OK** after the changes.

Live authenticated DEV acceptance and permanent-removal commissioning remain held as described above. These tests do not authorize deletion of a real account or prove complete cross-canister drain on the installed engine.
