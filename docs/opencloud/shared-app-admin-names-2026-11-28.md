# Shared app-admin encrypted names — OpenCloud DEV first

## Scope and key separation

- Original personal profile names keep their individual `display_name` records and keys.
- Existing `clubnames:<club>` / `club_display_name:<club>` records and keys are unchanged.
- Each PII canister now has a dedicated `appadminnames:<generation>` identity and `app_admin_display_name` records. This is not a club identifier and is isolated by the existing PII canister/vetKD derivation boundary in DEV and PROD.
- `vetkey-app-admin-names-v1:<generation>` identifies the copy's key generation. Additive migration `20261128_220000.mo` starts generation 1 without changing existing records.
- All encryption and decryption remains in `frontend/src/live/piiVetKeys.ts`; neither canister receives plaintext or key material.

## Writes and backfill

`refreshPrivateOwnAdminName` reads the owner's exact original ciphertext, checks any existing copy, and creates only a missing or stale-generation copy. The canister compares the exact original bytes and owner synchronously before committing. An existing current copy requires no personal-key derivation and no rewrite.

New registration and profile name changes call the same maintenance after the original encrypted name is confirmed. Existing accounts backfill automatically after their own original name is unlocked on a later sign-in; no name re-entry, governor plaintext access, bulk decrypt endpoint or old-deployment import exists. Missing/stale copies retain the existing personal-key read fallback, so names remain available during rollout.

Original name replacement and `delete_pii(..., "display_name")` invalidate admin copies as well as club copies. Suspension and recoverable deletion retain the copy and profile; restoration needs no re-encryption. Physical erasure of the original PII removes the admin copy through that existing authorized path. Account permanent-deletion commissioning is unchanged; once an account is erased its subject authorization fails closed, so any not-yet-erased ciphertext cannot be released through the admin endpoints. Admin subject lookup deliberately includes suspended/soft-deleted accounts so User Management can continue showing their names; the viewer must still be an active current app admin, and erased/removing subjects fail closed.

## Read path and revocation

- `get_private_profile_names_batch` returns current shared copies where present and original ciphertext otherwise.
- `get_private_profile_app_admin_name_vetkey` uses the pinned identity service's existing `read_private_profile_name_authorization` before and after one derivation. It never issues old-generation or personal keys.
- Ciphertext is batched (25 per scoped request), and concurrent pages/searches share one in-memory key promise per PII canister/admin/target. The key is not persisted on the device.
- Every refresh still performs an authorized ciphertext read. Revoking app-admin blocks new ciphertext and key replies. A cached key is never an application grant.
- Previously distributed keys and ciphertext cannot be remotely withdrawn. Rotation changes the generation; stale copies use personal fallback until their owners next sign in and refresh them. `rotate_app_admin_name_key(expected)` is governor-only, expected-generation checked and does not decrypt or rewrite data.
- A generation mismatch is an error, never a retry loop. The 30-second outer deadline remains as a failure guard, but a completed backfill no longer performs per-account derivations. Errors identify route, ciphertext, vetkey, decrypt or closing stages in diagnostics; the UI shows plain-English guidance only.

## Expected derivation and cycle reduction

Let `N` be encrypted accounts read and `P` the number of PII canisters holding them. Before this change a cold read derives up to `N` personal keys. After backfill it derives at most `P` shared keys. The engine relay currently attaches 30 billion cycles per `vetkd_derive_key`, so the estimated relay saving is:

`(N - P) × 30,000,000,000 cycles`

Examples: 100 accounts in one PII canister save about 2.97 trillion cycles; 100 accounts split across two save about 2.94 trillion. These are estimates, not measured cycle balances. Subsequent pagination/search/refresh in the same session should derive zero additional keys unless the generation changes or the session is cleared.

## Validation evidence

- PII canister and additive migration compile with moc 1.16.1; dedicated scope/rotation/invalidation Motoko checks pass.
- Identity service: all 279 Rust tests pass, including suspension → soft deletion → restoration name continuity and erased-subject refusal.
- Focused frontend suites: 119 tests in each sign-in mode (238 total), covering completed shared reads, mixed fallback, registration, next-sign-in backfill, rotation, cross-environment cache isolation, concurrent request coalescing, revocation, scope refusal and mismatch-loop prevention.
- All 62 existing OpenCloud deployment/commissioning policy tests pass. DEV and PROD keep separate PII canister mappings and no environment-specific principal was added to the implementation.
- Generated Candid and both TypeScript binding trees include the new endpoints; the repository's 17-contract drift check passes.

## Required live DEV acceptance (not claimed from offline tests)

1. Upgrade both OpenCloud DEV PII canisters and the shared identity service, then publish the DEV frontend through the existing main workflow. No new environment variable, canister, controller or wiring change is required.
2. Sign in as existing owners in base and g2 to trigger backfill. Confirm current names, a new registration and a name change; then open User Management as a current app admin.
3. Record browser timestamps from `[admin-names] directory unlock completed` and `[admin-names] shared key derived`. After backfill, a cold directory should log one derivation per used PII canister; pagination, searching and same-session refresh should log no more.
4. Verify suspension/reactivation and Delete → Deleted accounts → Restore → Current accounts retain names. Permanent-deletion testing remains subject to its separately commissioned safeguards and a disposable account.
5. Verify an ordinary/non-admin account cannot retrieve admin ciphertext or derive the shared key. Revoke a second admin and confirm a fresh read is refused. Previously downloaded plaintext/keys are outside remote revocation by design.
6. Exercise governor rotation only on DEV after the ordinary path passes; verify personal fallback during refresh and one new-generation derivation after owner backfill.
7. Record actual cold/warm latency, derivation counts and any cycle-balance delta in this file before asking Paul to approve PROD promotion.

No live DEV measurement, signed-in acceptance or PROD deployment is asserted by the offline checks. PROD remains held until DEV succeeds and Paul approves release.
