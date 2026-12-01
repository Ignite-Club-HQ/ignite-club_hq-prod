# DM cutover: vetKeys only

Approved scope: retire MLS, including existing MLS DM history. No legacy reader or history conversion is required.

## Release gates

- Complete and compile the vetKeys message send/read path, participant-only authorization, pagination, deletion, notification and sign-out integration before enabling cutover.
- Verify the installed ICP SDK API and generated Candid interfaces.
- Inventory MLS-only persistent state, backups, device credentials and client storage. Do not delete shared PII keys or unrelated messaging state.
- Restrict destructive migration to verified DEV canister identities; fail closed on unknown targets. Do not run against PROD.
- Remove MLS-only ciphertext and state, preserving unrelated conversations, accounts, club/team messages and existing PII encryption. Preserve non-reused conversation identifiers.
- Remove MLS dependencies, endpoints, workers and client storage only after replacement validation. No plaintext fallback.
- Verify participant access, cross-device retrieval, duplicate prevention, pagination beyond 256 messages, deletion and notifications.
- Production rollout and deletion require separate approval.

This document is a release contract, not an executable migration. No data is deleted by this commit.
