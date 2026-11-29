# DEV encryption worker cache follow-up

## Rule
DEV encryption must start using the current website security policy everywhere a member opens or uses a private chat, without changing accounts, keys or already-sent messages.

## Reproduction
The deployed page permits `wasm-unsafe-eval`, but a GET of immutable `/assets/worker-Dgq9xows.js` still returns the previous `script-src 'self'` policy. HEAD can return the newer policy, so HEAD alone is not acceptance. Fresh Chromium worker startup reproduces the WASM compilation refusal; a temporary corrected response policy permits startup.

## Checked paths
- Sign-in and background recent-DM preparation: read `useAuth.tsx` and `automaticSetup.ts`; both use `DevBrowserChatSetup` and the shared worker client.
- Normal and explicit acceptance DM setup: read `DevEncryptedConversation.tsx` and `browserSetup.ts`; both use the same shared worker asset, including enrollment, package creation and Welcome handling.
- Sending, receiving and reopened histories: read `EncryptedDirectMessageThread.tsx` and `mlsCandidate.ts`; worker restore/encrypt/decrypt use the shared factory. Exact acknowledgments do not need another worker.
- Personal-secret history recovery: read `historyRecovery.ts`; WebCrypto only, no WASM worker and no protocol-key restoration.
- Certified DEV/PROD website preparation: read `prepare-canister-dist.mjs`; WASM permission remains DEV-only and JavaScript eval/foreign workers stay blocked.
- Native and non-DEV preparation: read `automaticSetup.ts` and `DevEncryptedConversation.tsx`; native remains held and exact target checks preserve the DEV boundary.
- Server persistence is not a browser-WASM consumer; no backend source, contracts, permissions or settled data changed in this follow-up. This is not a new server-authorization audit.

## Correction and evidence
Use the supported object-form initializer with the existing pinned relative WASM asset. Changed executable worker bytes produce a new content hash on website compilation, rather than relying on cached headers for the unchanged immutable URL. No synthetic asset enters the application import graph.

All 11 offline real-WASM two-browser groups pass with the DEV CSP enforced on the actual worker responses, including automatic setup, bidirectional ciphertext, exact lost-reply reconciliation, reopening and failed-state preservation. Live fresh-asset and signed-in two-account acceptance remain pending deployment; offline fixtures do not prove live delivery.