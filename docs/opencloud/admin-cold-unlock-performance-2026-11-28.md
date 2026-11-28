# Cold app-admin name-read preparation

## Changes

Frontend-only optimization of OpenCloud administrator name reads:

- Start the public PII verification-key load when an exact build-pinned original PII authority is requested, alongside the complete registry opening. Previously this warm-up began only after the registry opening had completed. No private key, ciphertext, plaintext or permission is requested by this warm-up.
- Run the independent live routing-approval read alongside the complete registry read, instead of awaiting them sequentially. The final decision still checks the exact configuration revision, full group/removal wiring set and configuration hash. A refusal or mismatch still stops the read.
- Share only overlapping complete final registry/approval reads between the two name stores. Every later confirmation starts a fresh collect; neither successful nor refused evidence is retained after settlement.

Mainnet behavior is unchanged. No backend, Candid interface, migration, stored data, personal/club/admin encryption identity, key-rotation rule, account permissions, controller, routing configuration or PROD deployment changed. The one-shared-key-per-PII session cache and owner-authorized backfill remain unchanged.

## Performance evidence and limits

Deterministic concurrency tests exercise a 7-second registry read and a 9-second approval read: the new opening completes in 9 seconds, rather than their old sequential 16-second sum. This proves orchestration savings, **not real DEV name latency**.

Earlier read-only DEV measurements returned each PII public verification key in approximately 5.5 seconds. The warm-up can now overlap that public wait with registry opening, rather than adding it afterwards. The observed public-key timing is not a promised user-visible saving.

An anonymous read-only DEV metadata benchmark was attempted, but the registry/approval API refused anonymous access; no serial/parallel live comparison is claimed. A usable Internet Identity app-admin delegation remains unavailable, so actual signed-in first directory unlock, copy/backfill status, secret-key derivation time and cycle savings have not been measured.

## Safety and regression checks

Six focused test files passed in both ICP and email modes: **147 checks per mode, 294 total**. Tests cover overlapping opening requests, public warming restricted to build-pinned PII authorities, no warming of arbitrary references, shared complete closing collects, fresh reads after settlement, failed approval affecting every overlapping closer, approval revision mismatch, sign-in changes, unchanged mainnet behavior, and existing shared-key/revocation/cancellation/lifecycle behavior. Changed-code lint reported no errors; preview reported `build OK`.

The existing bounded deadlines still apply. This change removes safe-to-overlap waits; it does not guarantee instant first unlock or eliminate timeouts during stalled or refused authorized requests. Missing shared admin copies still require the owner's automatic refresh after unlocking their original name.