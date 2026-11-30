# Synthetic OpenMLS browser checkpoint

This isolated diagnostic is **not imported into Ignite**, not a canister, and not
a live DEV pilot. Only fake `synthetic:` labels and generated throwaway keys are
allowed. It cannot authorize real devices or production release.

## Reproduce

From this directory, with Rust, the `wasm32-unknown-unknown` target and wasm-pack:

```sh
CARGO_BUILD_JOBS=2 wasm-pack build --target web --release --no-opt
node --test recovery.test.mjs
python3 run_browser.py --output /tmp/browser/openmls-checkpoint/result.json
```

Keep the generated `pkg/` and `target/` out of version control. `Cargo.lock`
pins resolved dependencies. Load `probe.mjs` in a **fresh isolated browser origin**
with the generated web-target JS/WASM and `recovery.mjs` served beside it. Deny
all live app, canister and external network requests. Never use this diagnostic
with real credentials or copy it into the app import graph.

## What it checks

- OpenMLS 0.9.0 and RustCrypto 0.6.0, standard X25519/ChaCha20Poly1305/Ed25519 suite;
  no draft protocol features or plaintext/key debug logging.
- Two synthetic devices exchanging 100 exact Unicode messages, malformed input,
  tampering, outsider and replay refusal, member removal, snapshot/reopen.
- Optional backup using a high-entropy 32-byte **member-held** secret, HKDF-SHA256
  and AES-256-GCM via WebCrypto, distinct from the local history key. No password
  KDF, vetKey-derived recovery key, administrator recovery or secrets in logs.
- Encrypted history/state/exact outgoing ciphertext in one IndexedDB record;
  aborted transaction preserves the old complete record, successful commit
  supports byte-identical retry and resumed ratchet state.

## Important limits

The published SRLabs audit reviews older OpenMLS core code, **not this bridge,
RustCrypto provider, browser storage, recovery or delivery service**. This
checkpoint does not constitute an audit. Its application-level buffering tests
are not proof that every protocol mutation or storage failure is covered.

BasicCredentials here are fake names, **not verified Ignite principals/devices**.
Real device enrollment must bind signed keys to current authenticated membership
and require participant verification; canister/publisher trust needs review.

Snapshot restore here demonstrates same-device state continuity only. A lost-all-
devices backup may restore readable encrypted history, but must **not silently
resurrect old signing keys/epochs as a live device**. Recovered users must sign in,
enroll a new verified device and rejoin under current permissions and a fresh
epoch before sending. Server rollback protection, concurrent-device transactions,
revocation, suspended/deleted account checks and secure native storage remain
required before connecting DEV chats.

Whole history encryption, remote backup storage, recovery-secret presentation,
device linking and real Android/iOS acceptance are not implemented here.
No real cost, tap-to-readable latency or production readiness claim is made.

See `device-recovery-design.md` for the required live device enrollment,
failure-safe mutation and lost-all-devices recovery boundaries.