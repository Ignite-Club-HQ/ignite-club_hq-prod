# Held real-identity DEV OpenMLS worker

This is a separate locked Cargo workspace for OpenMLS 0.9.0. It is not the
synthetic checkpoint and is not part of the application's import graph.

It accepts canonical non-anonymous principals only, pinned to the existing
OpenCloud DEV identity authority, API host and two messaging canisters. MLS
credentials bind deployment, account, device and signature key; group IDs bind
deployment and conversation. Complete roster keys and all application header
fields are checked against the authenticated MLS group before plaintext is
accepted. A failed worker operation invalidates that entire worker candidate.

## Local verification

```sh
CARGO_BUILD_JOBS=2 cargo test --locked
CARGO_BUILD_JOBS=2 wasm-pack build --target web --release --no-opt -- --locked
```

`Cargo.lock` and the reviewed JS bindings are retained; `target/` is generated and ignored.
The reviewed binary lives in `frontend/public/wasm/` with its content hash in
the filename. After a rebuild, verify its SHA-256 and update the worker's public
URL plus the JS binding fallback; do not restore a source-relative WASM import.
`worker.mjs` fetches only that fixed public binary on its first client operation, never an engine URL
from browser settings. It restores acknowledged state, encrypts/decrypts and
exports candidate state; it does not perform service calls.

The TypeScript `DevEncryptedChat` coordinator passes plaintext only to the
worker, persists protocol/history/exact ciphertext outbox together under the
existing AES-GCM/revision-CAS store, then sends ciphertext. Received plaintext
is readable only after the candidate is securely committed. Unknown delivery
outcomes require exact ciphertext readback; there is no automatic retransmit.

## Still held

- No application import, UI switch, canister deployment or pilot activation.
- No additive ciphertext conversation/roster/send/read/receipt Candid API yet.
- No real caller-bound transport adapter; the injected transport contract is
  an integration boundary, not proof of server authorization.
- Device signing/enrollment, key-package publication/consumption, and initial
  Welcome delivery still need authenticated service orchestration.
- Native protected key storage, current-device revocation/epoch rotation and
  real authenticated DEV/Android/iOS acceptance remain outstanding.
- No inference/search/forward/schedule/attachment plaintext compatibility path.
- No per-message vetKeys calls, administrative recovery key or plaintext fallback.

Local library/worker/transport-fixture tests are not live DEV acceptance, phone
performance evidence, or permission to deploy to PROD.