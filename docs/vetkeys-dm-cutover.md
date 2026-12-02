# Native vetKeys direct messages in OpenCloud DEV

OpenCloud DEV uses its existing messaging and PII access-control canisters for encrypted direct messages. The existing DM screen and its desktop, iOS and Android WebViews use the same client path. Internet Identity supplies the caller principal. Existing Bridgewater and Basket Range email sign-in continues to use its separate Supabase routing.

## Key and message trust model

- Each DEV messaging shard is paired with its own PII authority and the existing DEV account-admission service. The messaging shard checks the exact two participants, current account admission, block status, removal fences and conversation state. It pins the audience on first key authorization or send. Application and governor roles confer no additional authority to derive a key or read ciphertext.
- PII uses the existing OpenCloud vetKD relay with the separate `ignite-dm-vetkeys-v1` context. The input is the messaging principal, a unit separator and the immutable conversation ID. PII asks the paired messaging canister for authorization before and after the paid derivation. The client generates a fresh transport key and verifies the returned encrypted vetKey under the paired PII canister's verification key with the official SDK.
- The SDK derives authenticated AES-GCM encryption material. Associated data binds the message domain, messaging authority, conversation ID, message ID and sender principal. The canister records the authenticated ingress caller as sender. The receiving client checks ciphertext integrity and the associated data before showing text. The canisters see participants, dates, ciphertext and delivery metadata. Push notifications use generic text.
- Reply bodies and their target IDs are sealed together in version 2 message envelopes. Version 1 messages remain readable. Reaction ciphertext uses a separate authenticated identifier that binds the target message and reaction revision. The canister sees the reacting participant, target and revision. It stores one sealed value per participant and message, including a sealed removal, and reactions leave message ordering and unread counts alone.
- Key material stays in a bounded, account- and authority-scoped memory cache. Concurrent users of the same conversation key within that session share one derivation. Account changes and sign-out clear keys and previews. Access-change notifications invalidate open conversations, and each ciphertext read rechecks current access. Only the active chat uses a paced fallback read while its socket is unhealthy.
- A conversation-level vetKey can decrypt captured messages from that conversation. This design lacks MLS forward secrecy and post-compromise recovery. A participant or compromised device that retained the key and ciphertext can still decrypt those bytes after access is revoked. Trust includes the ICP subnet threshold, deployed canister code and its upgrade controllers, browser/WebView code and the participant's device. Application administrators and governors have no decryption override in the deployed API.

See [ICP vetKeys](https://docs.internetcomputer.org/concepts/vetkeys/) and the [official SDK documentation](https://dfinity.github.io/vetkeys/).

## DEV cutover

The DEV upgrade workflow verifies the two messaging/PII pairs and their existing account-admission authority, configures only those pairs, upgrades with stable memory retained and verifies installed hashes. It calls `retire_dev_dm_mls` as the DEV governor before publishing the new frontend. The cleanup is atomic per messaging canister and can be repeated. It drops the old encrypted-history, archive, enrollment, key-package and backup tables. Frozen migration layouts describe the deployed source states. Stable conversation IDs, non-MLS history, club and team messages, and PII are outside the cleanup.

Native DM calls stay closed until cleanup completes. Pinned DEV messaging canisters reject new plaintext DM sends, edits and scheduled messages. Server-generated welcome and system DMs cannot post plaintext on the new path. The existing notification queue remains available for system alerts. The DEV upgrade workflow is branch-bound to `main`. Keep this release out of the `prod` branch until a separate PROD transition is approved.

## Device acceptance after DEV deployment

- Use two admitted DEV accounts. Open the same thread in a desktop browser, iOS and Android. Send to the other account while its devices are offline, then reopen it on a device with a fresh sign-in. Check sent and received text and the inbox preview.
- Press and hold a confirmed encrypted message. Reply and add, replace, and remove a reaction. Check the other participant's open thread and reopen it on a fresh device. Check that replies show the original message when it is loaded and that reactions leave the inbox preview and unread count alone.
- Confirm generic push delivery while the recipient's app is closed. Open the notification and check that it jumps to the message. Check unread counts, read receipts and older-page loading.
- Block and unblock the peer. Check that a refresh clears inaccessible content and that sends are refused while blocked. Delete for one participant, reopen on another device as that participant, and confirm the peer's history is still present. Check account switching and sign-out with an open chat.
- Repeat existing club/team chat and encrypted PII reads, plus Bridgewater and Basket Range email sign-in. Keep the observed device, build, account and canister environment in the acceptance record.
