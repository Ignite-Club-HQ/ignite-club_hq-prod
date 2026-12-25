# Phase 1 package release

The upgraded actor and Edge package are deployed with the commercial release closed. Treat the pilot README privacy, identity, mail and legal gaps as launch blockers. Its sandbox instructions are for a separate installation. Business login uses Internet Identity. Email contact verification does not grant access. Obtain approval for AUD direct charges on the club account, the 10% application fee rounded to cents, GST treatment, cancellation rules and refund authority. No subscription funding.

1. Preserve the existing production canister and identity authority. Verify read_member_admission and both pinned club authorities. Before any configure call, commission_marketplace with the dedicated settlement principal. This is irreversible and requires an unused ledger. Verify marketplace_status returns production true and open false.
2. Use only the application Supabase release procedure below for hosting. Keep the website payment build flag off until end-to-end acceptance.
3. Confirm Connect event coverage for checkout, refunds and disputes. Never use the subscription endpoint for marketplace events.
4. Build the reviewed website with VITE_IGNITE_ENV=prod, VITE_SPONSORSHIP_PACKAGES=enabled and VITE_BUSINESS_DOMAIN_CANISTER_ID set to that public ID. Never embed secrets. Check closed routes, II origins, verification, authorised club administration, terms, support and reconciliation procedures before opening. Controller configure(true, []) grants public access. Verify catalogue and order status against the correct club. Reconcile the first authorised sale to the connected charge and actual platform fee before expanding.
5. Pause via configure(false, []). Keep reconciliation running. Review outstanding reservations and expire open hosted sessions in Stripe where appropriate. Pausing cannot revoke issued Stripe URLs. Rotate the worker while paused if compromised. For an approved full refund use approve_package_refund then node production-worker.mjs refund ORDER_ID with a second operator checking the charge and fee reversal. Preserve records and investigate discrepancies before reopening.

## Initial OpenCloud installation

The prod.json standalone.business_domain entry records the latest verified closed module in ignite_prod_v2. Keep it separate from the 32-service automatic upgrade workflow. The operator reports the SHA-256 of the gzip file. The initial build used motoko 5.12.0, bundled core, main.mo compiled in ic mode and Node 24 gzip level 9. Verify the installed hash and controllers before a future upgrade.

## Business contact verification

The production actor retains the anonymous second constructor argument for compatibility. The production pin disables legacy verifier rotation, issue_code and pending_codes. No mail identity, mail timer or mail cron is required. The separate Stripe identity and payment safeguards still apply.

An admitted owner requests a code. ICP rate limits each business to one request in five minutes, generates independent 128-bit ticket and code values from raw_rand and rechecks ownership after awaits. The proxy posts only the ticket to /functions/v1/ignite-marketplace/contact. Treat it as a bearer secret. Keep request bodies, query arguments, email addresses and codes out of logs. The Edge Function checks a signed ICP query against the pinned canister. Ticket access ends on callback, upgrade, invalidation or after 90 seconds. Resend deduplicates repeated deliveries by ticket digest. Provider acceptance does not prove inbox delivery. The contact code expires after 15 minutes or five incorrect attempts.

The outcall requests non-replicated delivery (experimental) and attaches a 4 billion cycle budget via the production engine proxy. Monitor proxy funding, request volume, provider errors and latency. Validate actual engine support and measured cost before public launch. An ambiguous response leaves the code usable if delivered. After the cooldown an owner can request a replacement. Do not relax signature verification or use a client-provided recipient.

mailConfigured indicates the canister transport is selected. It does not measure external availability. Keep IGNITE_MAIL_RELEASE unset until an authorised controlled delivery test with a real consenting owner. Require the app PROD Resend key and verified ICP_EMAIL_FROM. For rollback remove IGNITE_MAIL_RELEASE and pause the canister. No Stripe flag is needed for the contact endpoint.

## Selected hosting — application Supabase and ICP

Use the app DEV and PROD Supabase projects only. Do not schedule the previous Website deployment or use its endpoint for new events. The Linux unit examples are superseded. App Dev accepts authenticated check requests only and refuses mail, settlement and Connect events even with live credentials. Use synthetic worker tests there. The production ICP bindings are behind the production project check.

1. Run node scripts/marketplace-package.mjs --write after changing the runtime. Commit both source and package. Run the package check without --write, the Supabase release tests and the business_domain tests. Promote identical sources from main to prod. The app migration is already installed. Do not replay it. No credentials or scheduled jobs belong in schema promotion. Review the full target history and release plan before changing its disposition. Confirm the schema before publishing the production function.
2. Deployment targets supabase/functions/ignite-marketplace only. Its own authentication checks Stripe signatures and single-use 45-second job tickets. A check can be dispatched once with ignite_marketplace.dispatch('check', project_ref) as the database owner. Confirm the HTTP response is 204. The private ticket table stores digests only. No reusable token enters the HTTP queue.
3. After release review, provision separate Edge secrets in app PROD only. Use IGNITE_MARKETPLACE_IDENTITY_JSON only for the non-controller payment worker and commission its public principal on ICP. Verify ICP_EMAIL_FROM, RESEND_API_KEY, STRIPE_SECRET_KEY, IGNITE_CONNECT_ACCOUNTS and IGNITE_MARKETPLACE_WEBHOOK_SECRET. Project secrets are shared with other Edge functions. Audit other deployments first. Keep the release flags unset through testing.
4. After a sandbox rehearsal and approval of the live club mapping, use the app PROD /functions/v1/ignite-marketplace/connect endpoint. Keep existing subscription webhooks untouched. Set IGNITE_MAIL_RELEASE and IGNITE_MARKETPLACE_RELEASE independently to the marketplace ID only after readiness. Schedule runtime/supabase-cron.sql with the local project ref after reviewing the target. Verify webhooks, consumption and retries before enabling the site. Never log raw bodies, contact addresses, codes or signing keys.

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
