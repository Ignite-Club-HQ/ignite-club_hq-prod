# DEV private-chat integration draft: partial foundations, release held

## Not integrated or ready to deploy

This draft does **not** implement real encrypted DEV direct messages. It implements
disconnected client security foundations only. Ordinary messaging, existing
history/accounts, deployed interfaces and every live environment are unchanged.
No synthetic MLS identities/allowlist are imported by the new client code.

**Blocking platform restriction:** drafts cannot create or modify migration files.
The requested additive Motoko migrations must be completed from the main project;
without them, adding stable state/endpoints or regenerating pretend contracts would
be unsafe. No migrations, canister source or Candid bindings were changed here.

## Implemented files

All client files are in `frontend/src/live/privateChat/`, with no imports from
ordinary application entry points or messaging paths:

- `scope.ts`: exact OpenCloud DEV host, identity and both messaging authority pins;
  canonical nonanonymous principals, bounded identifiers and lossless Nat64 text;
  immutable compile-time release hold and plain-English errors.
- `deviceLink.ts`: Ed25519 proof-of-possession and explicitly confirmed full SHA-256
  linking fingerprint, dual signatures over scope, device key, package digest,
  approving principal/device, nonce, expiry, membership revision and generation.
  Mutable proof bytes are copied before awaits. **Not a server enrollment endpoint**:
  no current-principal/membership validation or consumed nonce registry is claimed.
- `sealedState.ts`: nonextractable AES-256-GCM key requirement, authenticated full
  scope/revision, bounded sealed bytes and actual IndexedDB atomic revision CAS.
  The complete protocol/history/exact outbox payload is opaque to the store.
  No native key storage or persistent browser key is supplied silently.
- `candidateCommit.ts`: restores only acknowledged payload, authorizes before and
  after candidate mutation, seals once, commits once by CAS, disposes candidates
  on every path and wipes tracked buffers on close. Unknown commits do not replay
  protocol mutations; the next operation rereads storage. Caller must close this
  disconnected session on account changes. **No real MLS worker is supplied**.
- `historyRecovery.ts`: optional random 32-byte member-secret HKDF/AES-GCM backup
  of strictly whitelisted retained message fields only; live signing/epoch/outbox
  state cannot enter this format or be imported into the protocol session.
  Remote backup storage/permission checks and recovery UI are not implemented.
- `envelope.ts`: proposed versioned ciphertext framing validation with scope,
  sender/device/generation/revision and bounded ciphertext; rejects plaintext
  extra fields. This is not a published contract or MLS authentication. Text
  processing, polls/files/reports remain held rather than pretending safe support.
- `securityFoundations.test.ts`: concrete tests of those boundaries; fake signed
  keys and authorizer/store doubles are adapter tests, **not live ICP acceptance**.
- Scoped `AGENTS.md`: architecture isolation, sealed-state CAS and history-only
  recovery rules; root is already at its instruction budget.

## Validation

- 29 new frontend security tests and 3 existing send-order tests: **32 passed**.
- 6 actual isolated Chromium IndexedDB checks: one winner in revision race,
  exact decryption/readback, cancelled writes preserve revision, encrypted
  records reopen and contain no readable test history. No external/live calls.
  Screenshot inspected; browser 147.0.7727.15, no page errors.
- 37 messaging-workflow/environment/publication safety checks: **37 passed**.
- Candid drift: **all 17 existing contracts pass**; no new methods generated.
- Changed-client ESLint and preview build logs pass. No backend validation of new
  encryption endpoints is claimed because no new endpoints/migrations exist.

Tests do not establish permission enforcement in a canister or production
cryptography review. No existing tests/baselines were suppressed or changed.

## Actual acceptance and cost blockers

No authorized Internet Identity sessions for two disposable DEV accounts were
available, no ICP CLI was installed, and no real Android/iOS devices were used.
The Lovable session command refused because it cannot mint a session for this
user-managed Supabase backend; that route cannot provide ICP delegations anyway.
No account was created, mutated, suspended, deleted or restored to work around it.

Authenticated exchange/reopen, server/queue/log ciphertext-only inspection,
real membership/revocation/lifecycle, lost-device rejoin, real-phone timings,
actual relay consumption and OpenCloud price/funding evidence are **not measured**.
There is no monthly cash estimate or ≤5% cost-gate pass from these tests.
The release gate remains held regardless of fast local tests.

## Safe completion/deployment sequence — not an executable release procedure

There is **no safe deployment command for this partial draft**. Do not upgrade
canisters or enable a pilot from these client tests. Complete in this order:

1. From the main project, add new, later-sorted Motoko migrations without editing
   old steps. Implement device nonce consumption, dual proofs, pinned approvers,
   exact current admission/participant/block/lifecycle checks before and after
   awaits. Bind DEV targets and no existing-history conversion. Review stable
   compatibility against the installed module before any DEV upgrade.
2. Implement a non-synthetic, reviewed OpenMLS worker/transactional provider and
   platform-protected key storage. Bind real verified roster credentials, central
   decryption, exact idempotent outbox, receive replay handling, control delivery,
   generation transitions and per-account cleanup. Test every mutation/failure
   boundary, not only send. Complete advisory/provider/application review.
3. Add explicit new ciphertext policy/envelopes and reject all legacy plaintext
   writes/edits/forwards/schedules/AI/search bypasses for pilot conversations on
   the server. Keep legacy DMs unchanged. Complete encrypted file keys/quotas,
   generic notifications and explicit participant-selected report audiences;
   unsupported features must remain held.
4. Regenerate the Candid contract and both binding directories; run backend,
   frontend, lifecycle/unauthorized-device/crypto/failure tests and drift/workflow
   safety checks. Build using the existing OpenCloud DEV source-build process,
   verify exact existing `ignite_dev_v2` IDs and governor identity. Never create,
   reinstall, change controllers or touch PROD/mainnet/Supabase/email/hosting.
5. Only after the complete integration is reviewed, use the existing DEV
   upgrade-only workflow with before/after module evidence and unchanged data.
   Keep the **server pilot gate disabled**. An opt-in on disposable accounts
   needs a separately authorized test commissioning path, never a blanket flag.
6. Authorized two-account DEV web/Android/iOS acceptance: exchange/reopen/edit,
   tamper/replay/stale-generation/removal/suspension/soft-delete/restore,
   interrupted commits, verified new-device recovery and no service plaintext.
   Measure added warm p95 ≤200 ms, local crypto <100 ms, cold first readable page
   ≤3 s and ≤2 s above baseline including auth/resume. Measure actual derivation
   counts, storage/traffic/relay/provider prices and proposed ≤5% ongoing cost.
7. Only after all evidence passes, propose bounded DEV pilot activation. PROD
   requires successful DEV validation and Paul's separate release approval via
   the existing main→prod process; this draft gives no PROD or hosting approval.

Until completion, every item above remains a prerequisite, not authorization.