# Sponsorship package release rehearsal

**Review only. No deployment or production authorisation.** Baseline is app prod
9c3a58a703. Release pins are SHA-256 of the gzip artifacts in pins.json.
The patch applies to production/main.mo in memory. Neither the current
production compiler nor the existing registration and commissioning workflows
has been repointed. Merging the app client alone would break live ad reads.

## Reproduce

From backend/business_domain use Node 24.22.3, GNU patch, motoko 5.12.0,
@dfinity/pic 0.25.0 with its local PocketIC binary and @icp-sdk/core 6.1.5.
Set NODE_PATH to the local module directory when using external test packages.
Keep artifacts outside the repository.

    node release/build.cjs /tmp/ignite-rc
    node release/rehearse.cjs /tmp/ignite-rc
    node release/maintenance.test.mjs

Run the frontend tests MarketplaceSponsors.test.tsx and marketplaceTarget.test.ts
using the legacy Vitest config. The three frontend files match app Dev 71a29604.

PocketIC cannot allocate the OpenCloud subnet. One test installs the exact
modules at local addresses, exercising stable data but without production ID
checks. The other recompiles with local IDs for the marketplace, identity,
both club services and mail relay. It exercises the pinned safeguards including
rejection of an upgrade while open. All counterparties and receipts are
synthetic. Neither run tests real Stripe, email, Internet Identity, live data
volume, controller credentials or OpenCloud capacity.

## Operator sequence for review

1. Obtain explicit maintenance approval and an exclusive release lock. Confirm
   the website and app release targets, exact governor, engine, module hash
   and controller inventory, including other privileged controllers. Check
   memory and cycles headroom, pending orders, journal, club accounts and
   current published package IDs and revisions. Store only protected internal
   evidence. Defer if payments or adjustments are unresolved. Avoid disrupting
   email verification in progress. Record the rollback module and app build.
2. Keep the existing worker, webhook intake and merchant configuration.
   Drain checkout creation and ensure worker reconciliation is healthy.
   The governor must verify the exact old build is open in package mode.
   Pause using configure(false,[]) only after the drain. Verify closed and
   recheck the journal and pending operations. A pause also blocks business
   workspace access. Webhooks can still update the ledger.
3. Under the same lock, require the old hash and a fresh checkpoint. Use only
   management upgrade mode with pre-upgrade enabled, memory persistence keep,
   the existing identity service and anonymous mail argument. Never reinstall.
   Verify the candidate hash, controllers, closed payment gate, mail binding,
   identity, both clubs and journal. Compare any deltas with webhook evidence.
   Stop on ambiguous results and read certified state before retrying.
4. Coordinate the matching app client while closed. Older clients receive an
   empty placement list. The new active_placements method checks current Pro
   eligibility. Off-app packages never generate app placements. Verify app
   rollout and contact service health. No new trial or subscription switches.
5. Before first reopen only, if checks fail and no new-format writes occurred,
   restore the exact old module by memory-preserving upgrade while closed,
   restore the matching client and verify both. Reopening is a separate action.
   Never roll back over new writes or restore an old payment snapshot.
6. Reopen only the verified old or new build from this maintenance window.
   The stock worker checks the open flag before refreshing destinations.
   After reopen require a successful authorised worker sweep, fresh account
   attestations and restored catalogue within the five-minute readiness window.
   The catalogue is temporarily empty after upgrade. Validate the seller
   inventory even when the pre-release catalogue was empty. Reconcile the
   ledger. Fail closed on mismatch and investigate before another attempt.
   Check signup and approved-package visibility without a real charge.

## Remaining live integration

maintenance.mjs is a tested transition contract with injected operations.
It contains no signer. A production runner still needs to bind verify to
certified hash and controller reads, upgrade to the pinned governor proxy,
and ready to auditable drain, checkpoint, no-new-write, restore and catalogue
checks. Bind all actions to one approved maintenance window with durable phase
tracking. Never use fixture callbacks in a live runner. Require independent
approval before live actions. The legacy UPGRADE CLOSED and ARM VERIFIED
PACKAGES jobs cannot perform this release. Do not merge this client ahead
of the coordinated rollout.
