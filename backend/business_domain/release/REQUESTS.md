# Private request release candidate

Review only. The governor accepts two forward transitions. The requests
route moves from the deployed payout hash to the request candidate in
request-pins.json. The recovery route moves from that candidate to the
schema-compatible build in recovery-pin.json. It disables new requests and
private reservations. Existing parties can read and close pending requests.
Ordinary public checkout and settlement reporting remain available.

Both routes require a separate successful signing check for the same route
and production commit. Confirm that the engine supports snapshots, has room
for a fresh snapshot and has a reviewed retention plan before maintenance.
Snapshot calls use direct ICP management ingress with the pinned marketplace
as effective target and the existing certified governor as controller. The
engine proxy does not relay snapshots. Never change protection or controllers
to resolve a rejected preflight. Listing alone does not prove creation.
The signing check lists snapshots without creating any. After pause, the
upgrade takes a new snapshot, checks its ID, timestamp and size against a
second inventory and records only a hashed ID and metadata. No snapshot is
replaced, downloaded, deleted or loaded by the production workflow.

If a snapshot or install acknowledgement is missing, inspect the phase
receipt, certified module and gate before taking action. Keep the marketplace
closed if recovery is uncertain. Never reopen solely to enter the recovery
route. A closed incident needs a separately reviewed operation. Preserve
the current journal and any subsequent Stripe events. A snapshot omits
settings and cannot reverse external payments. Do not restore an old ledger
over later transactions.

## Offline verification

Run from backend/business_domain with Node 24.22.3, GNU patch, motoko
5.12.0, @icp-sdk/core 6.1.5 and @dfinity/pic 0.25.0 with its local binary.
Use an empty external directory. Set NODE_PATH for external compiler modules.

    node release/request-build.cjs /tmp/request-candidate/marketplace-build
    node release/recovery-build.cjs /tmp/request-candidate/marketplace-build
    RUNNER_TEMP=/tmp/request-candidate node --test release/maintenance.test.mjs release/governor.test.mjs
    node release/rehearse.cjs /tmp/request-candidate/marketplace-build --requests

Compare the deployed module hash with request-pins.json previous, then the
candidate hash with the compiled output. The compiler first recreates the
package checkpoint to reproduce the original Motoko compiler state.
The rehearsal uses local identities and synthetic receipts. It checks the
existing payout release, private requests, retained financial records and
a pending request across a local snapshot restore and recovery upgrades. Address remapping exercises the
OpenCloud-only checks locally. No Stripe payment is executed.

## Sponsor-paid fee rollout

Use the worker from the same change. Preserve the connected-account webhook
for historical direct charges. Before enabling new pricing, configure a separate
Stripe **platform account** webhook at the existing worker URL with the final
path segment changed from `connect` to `destination`. Use the same event set
as `connect-endpoint.json` with connected-account events off. Store its unique
signing secret in Supabase as `IGNITE_DESTINATION_WEBHOOK_SECRET`. Do not
configure live secrets in Dev. The unsigned release probe expects 400 after
configuration. This does not prove signed delivery. Verify delivery, platform
fee liability, transfer capability, GST treatment, terms and dispute handling
before the pilot. Keep both endpoints until all legacy obligations are resolved.

New clients use `club_package_net` with the club amount in cents. Deploy the
canister and clients in a coordinated window. Stale write calls reject. An
edit requires review and recalculates the total. Existing listings and orders
keep their old quotes until repriced. Check the catalogue before reopening.

The minimum A$1 club amount implies a fee of at least ten cents. Calculating
10% of the all-in total therefore always differs from calculating 10% of
the club amount by at least one cent. The worker requires exactly one match.
Do not change these bounds or rates without versioning the stored contract.

For an A$700 package verify a single A$770 platform charge, A$70 application
fee, A$700 club balance credit and processing fees debited to Ignite. Verify
the actual bank payout separately. A full refund must reverse the transfer
and return the fee. Check both balances. Processing costs may not be returned.
Do not auto-retry or mark a refund complete on missing evidence.

## Release order

1. Review both Dev changes and their complete promotion diffs. Confirm the
   first authorised AU club has a verified Stripe destination and a linked,
   verified and approved sponsor. Check payout readiness and reconciliation.
2. With a separately reviewed maintenance change and production approval,
   drain checkout work, pause, verify ledger and release hashes, take and
   verify a recovery snapshot, then upgrade while closed. Reopen only after
   the production bindings, ledger and worker checks pass. Re-attest payout
   destinations and verify the catalogue before enabling website requests.
3. Keep IGNITE_SPONSOR_REQUESTS unset until those checks pass. The website
   release requires enabled packages plus that explicit enabled setting.
   A website rebuild is required. Check both accounts, the private offer,
   decline, reissue, fee, one-off checkout and settlement against Stripe.
   A reservation alone does not confirm payment or a bank payout.
4. If an incident occurs, pause new actions, preserve the ledger and recover
   with a schema-compatible release. Hiding the website panel alone can
   strand outstanding private offers. Resolve these before withdrawing access.

Reminder delivery is compiled off. The Dev relay must never be pointed at
production. A later release needs an approved production resolver and mail
template, consent controls, suppression handling and delivery monitoring.
No automated debit or subscription funding is included.
