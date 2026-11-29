# OpenCloud DEV User Management regression

## Verified against the deployed DEV environment

- Target: `ignite_dev_v2`, identity `h5lly-yyaaa-aaac5-aadqq-cai`, API host `https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net`.
- GitHub run [46187859963](https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/46187859963), source `9ec6e8be80be09b581ebe1eb0092ca8fe1760de3`: backend upgrade succeeded at 20:48:33 UTC; frontend deployment succeeded at 20:50:29 UTC. Neither job was skipped.
- Certified deployed module hash: `d29bf6ba7924134ff23f73ac1a29d4bb34e8646fe27404920674692358925d98`.
- Certified `candid:service` is byte-for-byte identical to the repository's `identity_access.did`, including `list_admin_accounts`, optional `deleted : opt SoftDeletion`, `soft_delete_account` and `restore_deleted_account`.
- An anonymous consensus `list_admin_accounts` call, using the current generated frontend actor, settled with `Authenticated user required`. Authorization remains closed; the service is reachable. This is **not** a positive account-directory test.
- Published DEV `/admin/users` and local preview both redirect signed-out visitors to `/auth`; neither produced a browser runtime error at 411×770.

## Reproduced defects and corrections

1. The page indexed `user.deleted[0]` unconditionally. A pre-change account row without the new optional property crashed the page with `Cannot read properties of undefined (reading '0')`. The regression reproduced before the optional guard and passed afterwards. The reader normalizes missing optional metadata to `[]`; the renderer also accepts existing cached rows. No account/profile/name reference is rewritten or dropped. Current generated Candid also correctly decodes a legacy wire reply without this optional field.
2. The directory awaited the whole dispatch/actor/update response with no deadline. A stalled promise could leave the skeleton indefinitely; retries could prolong it or pause offline. The full read now has a 20-second deadline, cancellation, no automatic retries and no offline-paused initial query. A failure is an error, never an empty successful inventory; admins can explicitly retry.
3. Deleted-account filtering examined only loaded pages. Selecting Deleted accounts now continues pagination while more pages remain, stopping on errors rather than falsely announcing an empty deleted inventory.
4. Name unlocking is independently bounded at 30 seconds; account rows remain available when decryption fails. Club-role reads are also bounded, and read errors are translated to plain English. Privileged mutations are not time-boxed or automatically retried.

The legacy-row crash and unbounded loading are confirmed source defects. Without the affected signed-in session's request/response evidence, they are **not proof of the exact cause of Paul's observed live incident**. A missing backend upgrade or mismatched deployed Candid has been ruled out.

## Validation

- 34 focused frontend tests passed in ICP mode and the same 34 passed in email mode: Candid legacy/current decoding, current/deleted accounts, pagination, suspended reactivation, soft-delete confirmation, cancellation, restoration, permanent-deletion confirmation, encrypted-name readers, bounded requests and failed-read semantics.
- 8 identity soft-deletion tests and 3 admin-directory tests passed: preserved profiles, encrypted references, roles, families and other accounts; protected identities; restoration to prior status; retained lifecycle holds and erasure staying disabled.
- 8 OpenCloud DEV deployment/key-isolation tests passed.
- Candid drift check passed for all 17 active contracts; preview build log reports `build OK`.

## Remaining live acceptance — not claimed complete

This sandbox cannot mint the user's Internet Identity delegation or a user-managed Supabase session; the available DEV governor remains only in GitHub's existing secret storage. No keys, sessions or identities were exported or created.

The existing manual `[TEST] OpenCloud DEV publisher and governor access` workflow now starts with a bounded, content-free authenticated account readback (`scripts/opencloud/dev-account-readback.mjs`). Once this source is synchronized to main, run that existing workflow on **main**. It verifies certified interface equivalence and pages actual accounts using the current generated binding, reporting only current/deleted counts, encrypted-reference/missing-profile counts and an account-set hash. It never changes accounts, names, controllers, settings or routing. Do not run a stale workflow source and treat its old management-access result as account validation.

Still required: successful authenticated DEV directory readback and an actual member-admin UI check of current/deleted accounts and encrypted-name decryption. A Delete → Deleted accounts → Restore → Current accounts test requires an owner-designated disposable account and an authorized DEV session; no existing account was deleted to simulate this. Permanent deletion remains disabled. PROD was not read, modified, merged or deployed.