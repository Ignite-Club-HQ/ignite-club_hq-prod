# Device and recovery boundary for the future DEV pilot

This is an implementation boundary, **not live commissioning or approval**.
The synthetic checkpoint does not establish an authenticated device registry.

## Separate three kinds of keys

1. **MLS device/signature/epoch secrets:** participant devices only; maintained
   protocol library; never use club-name, media-name or app-admin-name keys.
2. **Local history storage key:** per-account/device, protected at rest. Native
   secure storage and web threat model require evaluation before implementation.
   Account switch/sign-out must clear plaintext session state. Nothing sensitive
   is persisted in ordinary localStorage.
3. **Optional backup key:** derived on the device from a high-entropy member-held
   personal recovery secret with a distinct domain separator. The secret is never
   sent to ICP, a proxy, logging, analytics, AI or administrators. If an optional
   vetKey layer is later added, it must not replace this secret requirement.

Client-side WebCrypto AES-GCM/HKDF is exercised in the checkpoint, not invented
cryptographic primitives. A short password is not accepted as that secret.
Production secret generation, presentation, confirmation, native protection,
backup versions/retention and deletion policy remain to be implemented and
reviewed. Never derive a backup secret from a principal, PIN or II delegation.

## Authenticated enrollment and server delivery

- Internet Identity authenticates the member; it does **not** prove ownership of
  an MLS device key automatically. Bind the signed device/key-package record to
  the exact current member and deployment, verify possession, and require an
  existing participant/device's explicit enrollment verification.
- Bind membership revision, device roster, conversation and generation. Never
  let server-provided labels silently add a reader or substitute a key package.
- Server admission, blocks, suspension, soft deletion and current conversation
  permission remain mandatory before delivery and readback. MLS is additional
  protection, not an authorization replacement.
- Unknown membership/commit outcomes pause new sends until readback agrees.
  Preserve server idempotency and byte-identical outbox retries. An old client
  must not downgrade an encrypted conversation to plaintext.

## Transaction boundaries

For every protocol mutation, operate on a disposable candidate made from the
last acknowledged state; validate/authenticate, seal updated protocol state,
history and exact outbox bytes, then atomically commit under a per-device revision
lock. Only the acknowledged candidate becomes live. On write/authentication
failure, discard it and restore the last acknowledged state. Storage failures,
concurrent tabs/devices and crash points require explicit tests. Do not replay
encryption to retry an unknown network send.

The checkpoint exposed that an altered ciphertext can consume receiver ratchet
state even when processing returns an error. Its receive wrapper restores the
entire pre-call synthetic state on failure; the unchanged genuine ciphertext must
then still decrypt. This is a regression check, not proof of all failure paths.

The SRLabs report's acknowledged **S1-3** finding similarly describes divergence
between in-memory group state and failed provider writes. Its review excludes
production crypto/storage providers and app integration. JSON full-state
snapshots here are a diagnostic baseline, not the scalable production storage
design: use a reviewed transactional provider/device adapter before live wiring.

## Losing all devices

1. The member signs in to their same Ignite account through normal II recovery.
2. The member supplies their personal secret **locally** to open an authorized
   encrypted backup. II login alone cannot decrypt that backup.
3. Restore readable retained history with its original authors, timestamps and
   encryption boundary; do not claim current membership or restore access to
   conversations from which the member was removed.
4. Enroll a **new** verified device and obtain current participant consent and
   current membership before rejoining fresh conversation epochs. Do not resume
   stale live signing keys/ratchets from a remote backup.
5. Without a usable linked device or a valid backup and personal secret, history
   is unrecoverable. Administrators have no bypass or reset-to-readable action.

Backups retain readable history for their owner, so compromise of that backup
and secret exposes retained history; this limits historical protection despite
MLS's live ratchet properties. Disclose that trade-off and keep backups optional.
Removal cannot retract downloaded messages or screenshots.

## Required before connecting real DEV chats

- Review the pinned OpenMLS release, crypto provider and bridge dependencies;
  add RustSec/advisory review and independent application-level security review.
- Implement verified devices, worker isolation/bounded parsing, transactional
  storage, per-account cleanup, concurrency/rollback and encrypted remote backup.
- Add additive ciphertext contracts and regenerate Candid without changing old
  data; preserve routing, hard message deletion and lifecycle safeguards.
- Encrypt new private attachments with random file keys inside MLS envelopes;
  keep quotas; eliminate previews, server search and automatic AI plaintext for
  encrypted chats; explicit participant-selected reports only.
- Real signed-in DEV web/Android/iOS exchange/reopen/recovery/removal tests and
  matched speed/cycle/storage/traffic measurements. Synthetic timings are not
  real phone or OpenCloud acceptance. PROD remains unmodified and separately held.