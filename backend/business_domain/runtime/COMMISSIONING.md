### Closed commissioning checkpoint

Run `node runtime/check-commissioning.mjs` from this directory with the worker dependencies installed.
It sends anonymous status calls and empty POSTs. Exit 1 means an unmet condition, including
an uncommissioned ledger. Exit 2 means the check could not finish. After commissioning
and before releasing either service expect exit 0. A 503 only indicates unavailability.
Check the release settings separately. This does not verify worker signing authority,
seller eligibility, webhook delivery or mail delivery.

`runtime/connect-endpoint.json` is the proposed live Stripe Connect endpoint request.
Do not apply it to sandbox. After the rehearsal, confirm the approved account mapping,
look for an existing endpoint first and use connected-account events only. Store the
signing secret directly in the application production secret store. Before enabling
sales, verify signed delivery and replay, fee reconciliation and the scheduled sweep.
Leave subscription webhooks unchanged.

### Production worker identity

Only after reviewing all functions sharing the project's Edge secrets, run
"Prepare marketplace worker identity" manually from prod with the production
environment approval. Keep other secret writers paused during provisioning.
Supabase secret writes are upserts and the existence check is not atomic.
The workflow checks the closed uncommissioned installation, generates a fresh
Ed25519 identity in memory and records its public principal in the run log.
It does not commission ICP or enable checkout. A listed secret alone does not
prove the worker controls the principal. Verify that separately before any
irreversible controller call. After an ambiguous failure inspect the names
and the recorded public principal. Never delete or replace an identity on retry.

### Production signing identity review

The inventory in runtime/edge-inventory.json records the active production functions
after retirement. The initial review was incomplete. Supabase could not supply source
or hashes for get-or-create-club-bot v21 or oneshot-cancel-basket-range v16.
The other 123 deployed bundles were screened for direct worker-key references,
environment enumeration and dynamic lookups. Only ignite-marketplace referenced
the worker key directly. This static check does not establish secret isolation.
External imports and future deployments share the same trust boundary.

Do not replace missing hashes with placeholders. Obtain authoritative source and
review each deployment before refreshing the inventory. Recheck changed dependencies
and deployment permissions. If shared access cannot be approved, use an isolated
Supabase project with separate credentials and revalidate the production bindings.
The provisioning workflow requires an exact active version, digest and JWT setting
match. An API that omits these fields also blocks provisioning. Keep concurrent
deployments and secret writes paused during the operation.

The owner approved retirement of both routes. Production get-or-create-club-bot
v22 and oneshot-cancel-basket-range v17 now contain only the inert HTTP 410
handler. Source readback matched exactly and OPTIONS returned 410 with zero
body bytes on each route. The other 123 inventory entries were unchanged.
This closes the two metadata gaps. It does not grant approval to commission.
