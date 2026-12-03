# Ignite DEV encryption — remaining-work status

**Date:** 1 December 2026  
**Status:** Not complete; the multi-device/scalability candidate is not ready for DEV acceptance or deployment.

## What was preserved

The existing application implementation was restored unchanged after the unfinished candidate was held outside the application's import graph. Existing encryption, session renewal, secure storage, deletion authorization and completed deployment fixes remain in place. No canister upgrade, registry reset, ciphertext deletion, infrastructure change or PROD merge was performed. Email authentication and Codemagic workflows were not changed.

## Work attempted and held

- Added candidate signed additional-device approval support and multi-device MLS bootstrap operations.
- Drafted indexed receipt storage, byte allowances and cursor pagination instead of the low receipt limit.
- Drafted sealed local history pages with atomic ratchet/history writes.

These changes are **not deployed or enabled**. Their source is retained privately in `.lovable/held/dev-encryption-multidevice-candidate.patch` for continued implementation, rather than left in the running app.

## Remaining blockers

1. Finish the approval experience and test exact signed challenges, abandoned enrollment, revocation and concurrent registry changes.
2. Finish and validate complete two-human/multiple-device session renewal, package ownership, deterministic Welcome publication, offline devices and available historical-key continuity. The candidate does not establish production-ready concurrent multi-device behavior.
3. Resolve backend compilation and complete migration, indexed pagination, cutoff/unread and purge tests. Complete frontend cursor and archive integration before changing storage limits.
4. Rebuild and pin the reviewed WASM and generated contracts, then rerun full-project typing, backend runtime, security and cross-platform regression checks.
5. Deploy only the fully passing candidate to DEV and verify both backend groups and the frontend against the exact new source commit. No new deployment success is claimed here.

## Validation results from this work

| Check | Result | Scope |
| --- | --- | --- |
| Existing encryption regression suite | 17 test files / 142 tests passed | Restored baseline, using `vitest.legacy.config.mjs` |
| Candidate locked Rust unit tests | 15 passed | Local cryptography tests; not service authorization or live accounts |
| Candidate WASM rebuild | Cancelled before completion | No reviewed replacement asset deployed |
| Candidate backend compilation | Remaining failure | Not cleared for deployment |
| Full candidate type/migration/security/runtime suite | Incomplete | No comprehensive-pass claim |
| Live two-account acceptance | Not performed | Member sessions unavailable here |
| Physical iOS/Android testing | Not performed | Owner devices required |

The initial test commands omitted the project's legacy browser configuration and reported missing browser globals/aliases. The properly configured restored-baseline run passed; those initial failures are not evidence of an application regression.

## Native DEV isolation

Existing native secure-storage integration is retained. Source inspection is not proof of physical Keychain/Keystore persistence, hardware backing or biometric enforcement.

Do not use Codemagic debug jobs as DEV tests: they also select PROD services. Use an isolated disposable local copy with reviewed DEV configuration. Preserve the existing application identity and Internet Identity callback, synchronize there, and install only on a dedicated emulator or test phone without the PROD app installed. Do not install over a production application or alter the connected store workflows.

Before native testing, update the isolated copy from the reviewed source and run `npx cap sync`. Verify generated native plugin inclusion, DEV service selection and the existing native configuration before installing.

## Manual acceptance after implementation and verified DEV deployment

- With two authenticated DEV accounts, test a new DM and an existing DM in each messaging group: both directions, names, refresh, logout/sign-in and readable existing history.
- Add desktop, iOS and Android devices through signed approval; verify existing devices remain usable. Abandon an approval, then separately test explicit replacement and revocation.
- Test concurrent sends, offline-device return and supported-origin switching; verify no plaintext fallback, conflicting packages or endless setup.
- Exercise a long-running conversation beyond the old limits, older-message pagination and renewal without losing stored ciphertext or readable history where keys remain available.
- Test ordinary participant delete-for-self, participant app-admin delete-for-everyone, unauthorized rejection and DM recreation without identifier reuse.
- On physical phones, test app/device restart, lock/background/resume and an upgrade for secure-key persistence. Browser emulation does not substitute for these checks.

**Readiness conclusion:** Existing single-device DEV behavior remains available; the requested concurrent multi-device/scalability improvements remain unfinished and are held from deployment. PROD was not changed.