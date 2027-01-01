# Private request release candidate

Review only. The existing production governor targets the previous payout
transition. Do not use its install or rollback actions for this candidate.
The new module introduces stable requests, attempts and preferences. A direct
downgrade could discard those records. Require a restorable checkpoint and
a tested recovery procedure before changing the production governor.

## Offline verification

Use the toolchain in README.md from backend/business_domain with an empty
artifact directory outside the repository. Run both commands in order.

    node release/request-build.cjs /tmp/request-candidate
    node release/rehearse.cjs /tmp/request-candidate --requests

Compare the deployed module hash with request-pins.json previous, then the
candidate hash with the compiled output. The compiler first recreates the
package checkpoint to reproduce the original Motoko compiler state.
The rehearsal uses local identities and synthetic receipts. It checks the
existing payout release, private requests, retained financial records and
a pending request across a second upgrade. Address remapping exercises the
OpenCloud-only checks locally. No Stripe payment is executed.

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
