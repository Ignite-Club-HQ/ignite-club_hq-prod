# DEV private-chat device enrollment — release held

## Completed

The main project now has an additive messaging-domain device registry and four
generated consensus-update contracts: begin enrollment, complete enrollment,
read one's own devices, and revoke one's own device. An empty, later-sorted
migration introduces only this registry; existing messages and account rows are
not converted, rewritten or copied.

First enrollment requires the authenticated account and new-device signature.
Additional devices require a signature from an active device of that same
account, over the exact server-issued challenge. Authority, owner, revision,
device ID, signing key, package digest, approver, 32-byte nonce and 60-second
expiry are all signed with a portable canonical UTF-8 encoding. Revision CAS
consumes challenges, prevents concurrent enrollment replay, and cancels pending
approval on revocation. Revoked IDs/keys remain tombstoned. Rekey/merge refuses
registered credential owners instead of rewriting signed account bindings.

Every endpoint is **compile-time disabled**, with no environment/governor setter;
the additional exact DEV identity and two messaging-canister pins cannot enable
it. No new interface is imported by ordinary chat UI. No vetKeys derivation,
plaintext message, private signing key or recovery secret enters this registry.

The pinned TweetNaCl Motoko port is a candidate verification dependency, not an
audited production endorsement. Strict scalar and canonical/low-order point
checks follow published libsodium 1.0.18 validation; RFC 8032 vector 2 is a
positive independent signature control. Independent review remains required.

## Regression execution

The pure Motoko assertion file covers owner/authority isolation, exact signed
encoding, expiry, missing/wrong dual approval, consumed nonce, revoked approver,
retained credentials, stale revisions, capacity, overflow, malformed signatures,
low-order/noncanonical encodings and the closed DEV release gate.

The interpreter was too slow; the unchanged assertions were compiled to WASM
and executed locally with Wasmtime 51.0.0. The small host rejects all outgoing
messages and implements only the memory/principal operations needed by pure
assertions. **It is not PocketIC, a consensus permission test or a live chat.**
The final pure compiled run passed in approximately 1.6 seconds; that is not a
DEV unlock/enrollment latency or an ICP instruction/cost measurement.

Run from `backend/messaging_domain` after installing its pinned dependencies:

```sh
mops check
/root/.cache/mops/moc/1.16.1/moc $(mops sources) \
  -o /tmp/private-device-tests.wasm src/privateChatDevices.test.mo
python3 test/run-private-chat-devices.py /tmp/private-device-tests.wasm
```

The runner requires `wasmtime==51.0.0` in the local Python test environment;
it is not an application dependency. Contract generation remains the existing
Motoko generator and both icp-bindgen trees, with reserved labels normalized.

## Not completed or authorized

This is the device-enrollment slice, **not real DEV encrypted messaging**.
The non-synthetic OpenMLS worker, secure persistent/native device keys, verified
key-package/roster exchange, ciphertext send/read/control contracts, legacy-write
refusals, generic notification policy and account lifecycle/recovery acceptance
are unfinished. Device revocation alone does not perform an MLS epoch change.
All-devices-lost re-enrollment is held rather than resetting the registry.

Actual two-account DEV exchange and real Android/iOS speed, recovery and cost
gates remain blocked on that integration and authorized sessions/devices.
Installed-module stable compatibility and real before/after upgrade preservation
must be verified before any release; local source compatibility is not that proof.
No live mutation, pilot enablement, PROD, mainnet, Supabase, email, controller,
hosting or deployment-workflow change was performed by this task.