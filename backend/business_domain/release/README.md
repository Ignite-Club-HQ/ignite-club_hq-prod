# Sponsorship package and club payout release rehearsal

**Draft. No deployment or production authorisation.** Baseline is app prod
9c3a58a703. The governor uses the gzip SHA-256 digests in payout-rehearsal.json.
The package-only candidate in pins.json is a compiler checkpoint. The
governor rejects that intermediate module.
The patch applies to production/main.mo in memory. Neither the current
production compiler nor the existing registration and commissioning workflows
has been repointed. Merging the app client alone would break live ad reads.

## Reproduce

From backend/business_domain use Node 24.22.3, GNU patch, motoko 5.12.0,
@dfinity/pic 0.25.0 with its local PocketIC binary and @icp-sdk/core 6.1.5.
Set NODE_PATH to the local module directory when using external test packages.
Keep artifacts outside the repository.

    npm ci --ignore-scripts
    npm ci --prefix compiler --ignore-scripts
    NODE_PATH="$PWD/compiler/node_modules" node release/payout-build.cjs /tmp/ignite-rc/marketplace-build
    NODE_PATH="$PWD/compiler/node_modules" node release/rehearse.cjs /tmp/ignite-rc/marketplace-build --payout
    RUNNER_TEMP=/tmp/ignite-rc node --test release/maintenance.test.mjs release/governor.test.mjs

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
2. Preserve webhook intake and merchant configuration. Verify the matched
   worker release separately per CLUB-PAYOUTS.md. Keep onboarding disabled
   throughout maintenance. The signing job does not deploy the worker.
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

## Manual signing adapter

The production workflow must be registered on the default branch and run on
prod only. It requires the production environment, existing governor and
production project credentials, exact SHA, first attempt and exclusive
marketplace lock. Keep required reviewers enabled. The pull-request test job
has no production environment or signing secrets.

* CHECK PACKAGE SIGNING authenticates the governor and compares certified
  controller inventory and module hash, authority bindings, package mode,
  settled journal, worker gates, recent scheduled sweep and catalogue. It
  sends no configuration or upgrade calls. Invalid, unsigned probes cannot
  initiate a payment or send mail. Missing or delayed log evidence blocks
  release. Check the production log schema and retention on this run.
* PAUSE UPGRADE AND REOPEN VERIFIED PACKAGES requires fresh operator approval,
  the same SHA and a successful check run ID less than 30 minutes old.
  The operator must attest the app rollout, capacity and recovery readiness.
  The runner repeats preflight, closes the gate, rechecks the ledger, installs
  once with memory retained and verifies the new module before reopening.
  It waits up to 210 seconds for evidence of the normal worker sweep and
  compares the restored catalogue and ledger. During that interval the
  marketplace is open. Drift or a failed refresh requests immediate closure.
* Each phase is logged and a non-sensitive receipt is retained. This is a
  single window, not a resumable deployment. Cancellation, a governor error,
  network failure or timeout can leave the gate in an unknown state.
  Inspect certified status and receipts before any recovery. No automatic
  rollback, retry, reactivation of a paused ledger or arbitrary module input
  is supported. Recovery and any rollback require separate approval and a
  reviewed controller operation. The legacy registration and package-arm
  workflows cannot perform this upgrade. Do not use them to recover it.
