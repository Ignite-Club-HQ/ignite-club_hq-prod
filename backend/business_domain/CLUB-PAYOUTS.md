# Club payouts on Dev

Clubs can submit a package before connecting a payout account. Approval, public discovery, reservation and checkout still require a current destination attestation in production. Sponsors pay through Checkout. They do not configure Connect. Dev preview uses no live Stripe credentials.

## Operator procedure for the first club

1. Have a club administrator submit a package in the website club portal. The package remains in review. The administrator selects **Connect bank account** when ready.
2. A controller can read the restricted `payout_requests()` queue. Each request identifies the club, requesting Internet Identity principal and serial. Requests are temporary and expire after seven days or a release change. The queue is polled, with no automatic email.
3. Independently confirm the administrator's authority and the club's legal identity. Check for an existing connected account. For a new recipient, an authorised operator creates a connected account in the correct Ignite Stripe platform after approval. Never collect bank details by email. Confirm Stripe metadata `platform=ignite` and `club_id` exactly matches the approved club.
4. Use the existing unique `IGNITE_CONNECT_ACCOUNTS` mapping. Separately approve the same account and the verified administrator in the worker configuration `IGNITE_CONNECT_ONBOARDING`. The synthetic format is `{"club-id":{"account":"acct_example","admin":"verified-principal"}}`. Never accept account IDs from the club browser. Remove obsolete approvals on role or account changes. Revoke any outstanding access before reassigning a destination.
5. The authenticated payment sweep verifies the platform and mapping. For an incomplete account it creates a single-use Stripe-hosted onboarding link. The same authorised administrator selects **Check payout status** then **Continue to Stripe**. Links are temporary. Do not copy them into tickets or logs. Already submitted accounts with unresolved requirements need operator review through Stripe.
6. After Stripe returns to the club portal, sign in with the same Internet Identity and select the club again. Check status. Only Stripe's confirmed account capabilities and the worker attestation establish readiness. Keep the package in review until the normal listing checks pass.

## Release boundary

The guarded workflow builds the payout candidate from pinned production source. Never install the development actor. Before launch, prepare a separately reviewed upgrade from the actual deployed canister, rehearse stable state and Candid compatibility, deploy the matched actor and worker, and validate the sweep and return path. The optional onboarding setting must remain unset until that rollout. Removing it stops new link generation. Existing links can remain valid until they expire. No SQL schema changes or new server are required.

## Checks

Run `node onboarding.test.mjs`, `node payment-readiness.test.mjs` and `node test.cjs` from this directory with the existing PocketIC toolchain. No live charges, connected account creation or customer email is required.

## Local production upgrade rehearsal

From backend/business_domain with the same compiler and PocketIC toolchain as
release/README.md, use a new temporary output directory.

    out=$(mktemp -d)
    node --test *.test.mjs
    node test.cjs
    node release/payout-build.cjs "$out"
    node release/rehearse.cjs "$out" --payout

The payout build verifies the live baseline and package candidate, then adds
only the payout methods to the package candidate. The local checksums in
release/payout-rehearsal.json do not authorise deployment. The signing job uses the same checksums. The package-only digest is
an intermediate build check.

The first rehearsal exposed an incompatible downgrade with an additional
stable counter. The production candidate keeps the counter transient like
the queue and pairs it with the existing epoch, which advances on pinned
upgrades and reopening. This prevents reuse of a request serial on restart.
Rollback is tested while closed, before writing any new package formats.
PocketIC also tests remapped addresses so the pinned opening and pause
conditions run locally. Both tests use synthetic data.

The matched worker now sends Stripe Unix expiry seconds as the third
payout_reply argument. Links must have over a minute left on arrival.
The canister discards them at the earlier of Stripe expiry and ten minutes.
Approved incomplete accounts are omitted from readiness without failing the
sweep. Missing mappings, mismatches, disabled accounts and provider failures
still require review. An HTTP 204 is not evidence of payout readiness.

Keep onboarding off until the production upgrade and worker are approved
together. Follow the drain and pause steps in release/README.md, check saved
state, re-attest destinations, verify checkout and reopen under operator
control. Confirm the correct recipient and administrator before enabling a
club. Keep VITE_CLUB_PAYOUT_ONBOARDING off until the matched worker and
canister are verified and the first club is approved.
