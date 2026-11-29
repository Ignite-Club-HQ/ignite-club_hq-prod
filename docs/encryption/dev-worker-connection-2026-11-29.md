# DEV private-chat worker connection — 29 November 2026

## Status

**Partial implementation, not live DEV integration.** Real DEV chats still use
their existing messaging path. The application import hold and immutable DEV
device-enrollment release hold remain in place. No canister, existing account,
history, configuration, PROD, mainnet, Supabase, email or CI/CD was changed.

## Implemented

- Separate locked OpenMLS 0.9.0 workspace under `frontend/private-chat-mls`, not
  the synthetic bridge and not an application dependency.
- Canonical, non-anonymous account/device credentials bound to the exact DEV
  host, identity authority and either existing DEV messaging canister.
- A common conversation/group/wire scope for both participants, separate from
  each account/device's AES-GCM storage scope. The previous proposed envelope
  boundary is not used to carry live messages.
- Complete two-person roster validation against MLS member credentials and
  signature keys; header AAD binds conversation, revision, epoch, sender,
  device and message ID. Foreign groups, sender substitution, stale roster,
  altered keys, replay and tampering fail closed.
- Disposable browser worker restores acknowledged protocol state, encrypts or
  decrypts, exports a candidate snapshot, then terminates. Protocol failure,
  abort, unknown response and a ten-second worker deadline invalidate it.
- Coordinator seals protocol/history/exact outbox together and commits by
  revision CAS **before** ciphertext transmission. Receiving text becomes
  readable only after its authenticated candidate commits successfully.
- An exact receipt changes only sealed outbox status; it starts no extra MLS
  worker. Lost delivery replies are reconciled by exact ciphertext readback,
  never automatic resend or re-encryption. Pending unknown writes block the
  next send; mismatched receipts cannot acknowledge them.
- No per-message vetKeys calls, name-key fallback, administrator decryption
  key, server plaintext, or legacy `send_message` ciphertext tunnel.

## Verification

1. `cargo test --locked --manifest-path frontend/private-chat-mls/Cargo.toml`:
   10 native OpenMLS tests passed, including 100 alternating exact Unicode
   messages, wrong identities/groups/keys, metadata binding, replay and failed
   candidate restoration.
2. Locked web WASM compilation succeeded. Generated WASM: 2,398,229 bytes;
   SHA-256 `f9ad7bb887f0fb8e094d7fbe71ea7e2484a423e80f3516a06a25a64ae7f3fa75`.
   Generated `pkg/` and `target/` remain ignored; only source/lockfile is saved.
3. Focused TypeScript suites cover sealed storage, worker cancellation,
   ciphertext-only transmission, unknown outcomes, receive persistence,
   revocation during candidate mutation and account-session closure. Tests run
   in both ICP and email modes: 50 passed in each mode (100 total). The mocked
   worker tests prove coordination, not cryptography or live admission.
4. `python3 frontend/private-chat-mls/run_browser.py`: six verification groups
   passed using **real WASM workers**, sealed IndexedDB and an offline relay
   fixture. Ten alternating messages decrypted on the other device; replay,
   tamper/genuine retry, lost-reply reconciliation, local state restore and
   wrong-device storage access were exercised. External traffic was blocked;
   no real account or canister was used. Screenshot/result are temporary
   diagnostics under `/tmp/browser/private-chat-worker`.
5. The optimized standalone run's maximum full two-device roundtrip was
   327.8 ms. This includes worker startups and encrypted storage, but excludes
   real network/admission latency. It is **not** a matched baseline/p95
   measurement and does not satisfy or relax the approved speed/cost gates.
6. Preview reports `build OK`; no application imports this integration.

## Required before real DEV chats can use this

- Additive server ciphertext conversation/roster/key-package/Welcome/send/read
  and exact receipt contracts, with current admission and active-device checks
  repeated after awaits. Existing plaintext/history APIs must not bypass an
  encrypted conversation's policy.
- A typed real caller-bound transport adapter using those contracts, replacing
  only opt-in new DEV DMs; never an actor cast or a legacy message-body tunnel.
- Authenticated device enrollment signing, package publication/consumption,
  consent and Welcome delivery; current-device revocation must require a
  correctly authorized new epoch instead of silently retaining old keys.
- Reviewed bridge and protected persistent device keys on web/Android/iOS;
  history-only recovery must retain the member-secret-only boundary.
- Signed-in, dedicated two-account DEV acceptance, denial/removal/linking and
  real-phone speed/recovery/cost tests. The Lovable session helper refused
  session creation for this user-managed backend; no delegated DEV II session
  was supplied or injected. Credentials were not requested.

Only after those checks may a separate release change connect the application
and enable the DEV pilot. PROD remains held for separate approval.