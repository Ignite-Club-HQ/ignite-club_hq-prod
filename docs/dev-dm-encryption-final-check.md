# DEV DM encryption and deletion final checks

## Implemented
- Device challenges retain their exact nonce/revision/expiry CAS but do not invalidate an immutable enrolled ID/signing key. Ordinary enrollment cannot silently replace active devices; a separate confirmed replacement challenge is required at completion.
- Actual device revocation renews the same conversation into a fresh MLS generation. Old ciphertext and original sealed keys/history are retained, packages are retired rather than reused, and new consent/Welcome is required. Historical transport is read-only and freshly participant-authorized; no admin key or plaintext fallback exists.
- The default generation-one transport cannot adopt another generation. Confirmation restarts account-scoped background discovery. Web vault records retain only their original sealed/key/scope shape; native key-slot metadata remains native-only.
- The club admin reader keeps freshly verified aliases in the same execution segment. Delete-for-everyone requires current live global admin authority and exact conversation participation, rechecks local fences after the remote call, and distinguishes unavailability from denial.
- PRs #1749–#1754 remain intact, including the existing persistent identifier counter and immutable migration. PR #1754 DEV workflow 46600117860 succeeded for ee055af8e5e6c78f4912476c40af04043fb1db92.

## Verification
- 142 private-chat Vitest checks passed in each of the email/default and ICP configurations.
- 31 deployment, generated-contract syntax and fingerprinted worker-asset checks passed; Candid drift passed for 17 active contracts.
- Messaging and club compile with pinned Motoko 1.16.1; messaging additive migration compiles without changing existing state types or applied migrations.
- Bounded renewal policy tests execute for both DEV messaging authorities; exact participant deletion, linked-alias denial/freshness and global role scope policies execute successfully.
- 13 Chromium real-WASM/IndexedDB verification groups passed on desktop and phone emulation, including two-way encrypted delivery, replay/tamper refusal, exact unknown-delivery reconciliation, refresh/reopen, separate account keys, new generation MLS groups in both authorities, and cancelled/confirmed vault replacement with retained old keys.
- The real MLS worker was compiled from locked dependencies and its public asset fingerprint and generated fallback were checked. No source-relative WASM import is used.
- The existing full TweetNaCl device/ciphertext/package tests compile, but their full runtime is not claimed: the interpreter previously timed out, and a compiled WASI attempt is refused because the pinned dependency includes async functions unsupported by that target. The crypto dependency and tests were not altered to bypass this limitation.
- Preview compilation is successful. These focused checks do not assert a complete project-wide strict/product TypeScript run or physical/native acceptance.

## Deployment and acceptance limits
Only main/DEV code is changed. No PROD merge, grant, deployment or data write was performed. Existing canisters, IDs, infrastructure, historical records and encryption registries are preserved; no reset, reinstall or recreation is used. Email authentication code for retained clubs is unchanged.

The read-only GitHub observation confirmed the ccd4b2b6b DEV source build and backend upgrade job in run 46604030943 completed successfully; its website job remained in progress. Final frontend corrections publish through the existing main DEV workflow after source save; final module/website readback must be verified for that exact commit, not inferred from an earlier successful build.

Real authenticated two-member messaging/replacement/deletion, ordinary/admin name display, supported origin switching and physical phone acceptance remain unverified. The available sign-in helper refuses the user-managed backend; no usable Internet Identity member session or physical phone is available. Synthetic principals and service-shaped fixtures grant no live acceptance or PROD promotion authority. History cannot be recovered if all participant-held keys and the personal backup recovery secret are lost.
