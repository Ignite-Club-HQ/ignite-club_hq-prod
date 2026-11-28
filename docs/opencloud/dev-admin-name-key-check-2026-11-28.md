# DEV shared app-admin key investigation

## Live read-only evidence

Both OpenCloud DEV PII canisters were queried through the configured DEV API host, `https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net`:

| Group | PII canister | Certified module hash |
|---|---|---|
| G1 | `ekzhk-jaaaa-aaac5-aadya-cai` | `601ed86d46deedc90c8888ef53dbd974f4667868fae60c36a3c27e5403f1a5e8` |
| G2 | `fjvom-5yaaa-aaac5-aad6q-cai` | `601ed86d46deedc90c8888ef53dbd974f4667868fae60c36a3c27e5403f1a5e8` |

Their certified interfaces contain `get_private_profile_app_admin_name_vetkey`, `read_private_app_admin_name_lifecycle`, `refresh_private_app_admin_name_lifecycle`, and rotation. Both served a 96-byte public verification key: G1 in 5,455 ms, G2 in 5,534 ms. These are public-key relay timings, **not authenticated shared-key derivation or directory-unlocking timings**.

Anonymous requests to the shared app-admin key endpoint were refused by both stores with `Account admission denied or unavailable`. No encrypted names, secret keys, account records or configuration were changed. The two live Candid files match each other; repository formatting/type ordering differs, so byte-for-byte source equality is not claimed.

## Confirmed client defects and corrections

1. The speculative shared-key request included every candidate, even names returned under their original personal-key scheme. The server correctly requires all shared-key candidates to have current admin copies. Now the client waits for authorized ciphertext and sends only the shared-copy subset. An entirely unbackfilled page requests no shared key.
2. Personal fallback derivation was awaited before consuming the shared result. Now the independent tasks run concurrently. In partial admin mode, personal fallback has a 20-second deadline, records its own failure, and retains names successfully decrypted with the shared key. The shared key retains the existing protected-read ceiling, not the personal fallback's shorter limit. It does not retry the entire ciphertext batch or derive more shared keys after a personal fallback refusal. Public verification-key loading overlaps the ciphertext read.
3. The outer 30-second directory timeout did not propagate cancellation into hydration/crypto. The page now retires the inner attempt on cancellation, failure or completion. Late responses cannot begin new derivations or decrypt under a replacement attempt.

4. Paul's live diagnostic was `Name unlocking vetkey stage failed: Name unlocking timed out; please try again.` This is the outer page timer, not a backend refusal or proof that the shared relay failed. It cut off the existing bounded 20-second route opening, 120-second protected ciphertext/key read and 20-second final confirmation at 30 seconds. The page ceiling now matches those stages (160 seconds), propagates retirement, and remains bounded. This prevents premature rejection; it does **not** claim to speed up the canister derivation itself. Content-free batch counts distinguish shared copies from personal fallbacks in local diagnostics.

Personal encryption, shared club encryption, current server authorization, final registry checks, account lifecycle and all backend interfaces are unchanged. This does **not** prove which key type was being awaited for the supplied account.

## Validation

Six focused test files passed in both ICP and email modes: **137 checks per mode, 274 total**. Coverage includes completed shared pages, mixed copy/original pages, no shared derivation on unbackfilled-only pages, preserved shared names on personal refusal/timeout, concurrent derivation, retirement of late responses, successful cold shared reads beyond thirty seconds, the full page deadline, one shared derivation per PII canister, cross-environment isolation and revocation.

## Acceptance still required

A usable Internet Identity app-admin session is not available in this sandbox. Therefore successful live shared-key derivation, owner backfill completion, plaintext name decryption and actual directory latency/counts remain **unverified**. The supplied DEV **Copy details** output identifies the outer key-stage timeout, but not whether that account has a current shared copy. Never infer a successful secret-key derivation from the public-key check or anonymous refusal.

After the frontend correction reaches DEV, refresh User Management and inspect the shared-key derivation timing messages. Missing/stale copies still require the owner's automatically authorized refresh after their own name unlock; administrators cannot fabricate those copies from ciphertext. No PROD deployment or release is authorized by this evidence.