# Sponsorship package and club payout release rehearsal

Review only. See REQUESTS.md for current release hashes, recovery and
local rehearsal instructions. The production deploy workflow remains manual.
The registration and payout modules are compiler inputs, never recovery targets.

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
   email verification in progress. Record the compatible recovery module and app build.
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
5. If installation or verification is uncertain, stop. Inspect the certified
   module, controllers, gate state, checkpoint and payment evidence. Do not
   reinstall the old actor or replay a call. A paused incident requires
   separate review. The recovery route starts only on an open request actor.
6. Reopen only the verified destination of the approved maintenance window.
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
  snapshot inventory, settled journal, worker gates, recent scheduled sweep and catalogue. It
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
