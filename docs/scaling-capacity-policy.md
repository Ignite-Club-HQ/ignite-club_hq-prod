# Fill-first capacity preparation

Owner-approved starting thresholds: prepare at 70%, roll new clubs over at 80% of the tightest tested usable limit. Existing clubs are not moved. Low cycles require topping up, not expanding groups.

## Implemented

- `groupCapacityPolicy` measures the maximum used/tested-limit ratio across a complete expected resource set; unknown, missing, future, older-than-15-minute or foreign-deployment evidence fails closed.
- `groupPlacement` keeps the explicit current group below 80%, otherwise fills the most occupied eligible group. Only ready, approved/accepting, fueled, fresh groups in approved deployment/subnets qualify. No qualifying group returns a closed provisioning proposal, not permission to create a club.
- The authoritative router independently fills the most club-utilized eligible group below 80% of its governor-configured club and conservative heap budgets; exact integer ratios avoid rounding. Existing retry/assignment, fuel, freshness and deletion-lock behavior remains unchanged. The router does not yet represent processing or blob admission budgets: these must not be claimed as authoritative complete-resource enforcement.
- `prepare-group-capacity.yml` runs every 15 minutes (GitHub scheduling is best-effort), or manually. It reads `deploy/groups/capacity-evidence.json` and saves idempotent CLOSED preparation requests to `deploy/groups/capacity-requests.json`. A pending request or ready sibling suppresses duplicates. No deploy key, canister install, registration or enable path is reachable.
- Notification: when a run newly queues a request, it opens a GitHub issue titled "Prepare new group requested (70% capacity reached)" and marks the run failed with a clear message, so the owner is emailed and sees the red badge. Runs that only re-check an already-queued request stay silent and green.

## Still blocked, not automatic live creation

The current workspace has no verified complete capacity collector or tested processing-budget evidence. With no evidence file, the workflow reports that prerequisite and does nothing; stale evidence stops it. Do not supply invented limits or interpret management `memory_size` as blob admission capacity. `requiredResources` must come from the trusted full service/store inventory, not a user/browser selection; this offline module validates coverage against that supplied contract, not its independent completeness.

The workflow queues a request only. It does **not** create/install a new group's canisters. A production creation/install adapter and authenticated collector are still needed before actual automatic closed-canister preparation is possible. The existing manual configuration workflow remains for already-installed groups. Never turn a request into a fabricated installed provision record.

All production group-opening/account-access release gates stay unchanged and OFF. Deploying this router change requires the existing approved upgrade process. Full resource-capacity wiring and approval/readiness acceptance are prerequisites for live rollover. No mainnet changes or signed-in/native acceptance were run here.

## Evidence contract

The input has `policy` (deploymentId, currentGroupId, primarySubnet, approvedSubnets, additionalSubnetsEnabled) and `groups`. Each group has its matching deployment/subnet, clubs, enabled, ready, cyclesHealthy, existing byte/growth fields, and `capacity`: deploymentId, observedAtMs, requiredResources, readings. Every reading supplies resource, finite nonnegative used, positive testedLimit and a nonempty evidence reference. Units must match within each resource; include every storage admission, heap, processing and club-count limit from the approved inventory. Evidence references are provenance labels, not cryptographic attestations. Only the trusted operator collector may publish this file. Current time is taken by the script, not accepted from input.
## Live collector (batch 1)
The scheduled workflow reads each service's real memory and fuel (anonymous `memory_stats`/`cycles_balance`),
then `frontend/scripts/collect-group-capacity.ts` builds evidence against `deploy/groups/tested-limits.json`:
`{ deploymentId, groupId, subnetId, clubCount, storageLimitBytes: { <service>: bytes }, extra?: [...] }`.
Limits must come from load tests or app admission budgets (e.g. photo storage ~1.6 GB), never ICP headline memory.
Missing readings/limits write no evidence; low fuel blocks with "Top up". Processing limits go in `extra` once load-tested.

## Media admission evidence

Track payload bytes and allocator high-water as separate readings for each blob store. The [isolated mixed-size and small-file workloads](../frontend/scripts/test-media-realistic-capacity-replica.mjs) reached their allocation ceilings before the logical payload reached the 80% trigger. For capacity validation, include pending reservations where the authorised collector can read them, object-size mix and upload refusals. Use `extra` for an admission resource once its limit is tested and its live measurement is available. The local reservation rehearsal establishes behavior under its own flags and ceilings. Engine tier and team-count limits still require representative mixed-service load testing.

## Offline launch scenarios

Use the cost model with a rental amount explicitly chosen for each scenario. It runs locally and distinguishes onboarding from a month with an established device cache. It reports messaging by scope, names, photos and totals by club size through 30 teams. Use `--team-context-only` to model direct and team chat without shared club and group chat. Use `--key-price-aud` to vary the provisional derivation tariff and `--other-per-team-aud` to include a separate storage, bandwidth and other variable cost estimate. Omitting other variable costs leaves the results as an optimistic floor. The 125% threshold uses displayed impressions per distinct eligible adult and assumes each modelled team is active.

```sh
node scripts/opencloud/launch-cost-scenarios.mjs --engine-aud 250 --eligible-adults 15
```

The [engine-cost sensitivity](../scripts/opencloud/free-plan-engine-sensitivity.mjs) compares 25, 50, 100, 250, 500 and 1,000 clubs, with one, three or five active teams each. Give it the monthly rental for the configuration being considered and an assumed test-limit equivalent in active teams. It calculates when to prepare capacity at 70%, how many full clubs fit at the 80% routing threshold, and the cost of any additional engines. It reports separate economics for the first and returning months. Use an optional `--other-per-team-aud` input to add an explicit storage, bandwidth and other running-cost allowance. Live routing still requires resource-specific tests and measured utilisation. [OpenCloud pricing guide](https://opencloud.org/pricing).

The Internet Computer lists a management charge of 26,153,846,153 cycles per production `key_1` derivation. Ignite requests 30 billion cycles via the OpenCloud proxy. The agreed provider tariff and actual settlement require a matching usage statement. [Internet Computer cycle costs](https://docs.internetcomputer.org/references/cycle-costs/#vetkeys) · [Ignite proxy request](../backend/pii_access_control/src/EngineVetKd.mo).

```sh
node scripts/opencloud/free-plan-engine-sensitivity.mjs \
  --engine-aud 250 --key-aud 0.05 --tested-teams-per-engine 313
```

Run the [mixed-workload fixture](../frontend/scripts/test-launch-mixed-workload-replica.mjs) locally using the prepared source Wasm files. It creates disposable clubs and teams, exercises event creation and RSVP, team chat, uploads, and the notification queue, and records timings and memory by service. The local team allowance unlocks test inventory above the current Free limit. Push processing ends at the local queue, and the uploads use synthetic media bytes. Each successful scenario is saved before the next begins. The report includes the SHA-256 of the workload and each input Wasm.

```sh
POCKET_IC_BIN=/path/to/pocket-ic \
CLUB_DOMAIN_WASM=/path/to/club.wasm EVENTS_DOMAIN_WASM=/path/to/events.wasm \
MESSAGING_DOMAIN_WASM=/path/to/messaging.wasm NOTIFICATION_QUEUE_WASM=/path/to/queue.wasm \
MEDIA_BLOB_STORE_WASM=/path/to/blob.wasm MIXED_WORKLOAD_REPORT=/tmp/ignite-launch-replica.json \
node frontend/scripts/test-launch-mixed-workload-replica.mjs 50:1 50:3 50:5
```

Set `MIXED_WORKLOAD_SAMPLE_TEAMS` to run activity against a spread of teams after provisioning a larger cohort. `MIXED_WORKLOAD_MEMBERS_PER_TEAM=15` uses distinct synthetic players on every team. The default uses one player shared across each club's teams. A single player per exercised team sends the fixture's RSVP, message and upload. Review exercised teams and distinct provisioned players separately. Safe live-engine limits still require representative peak activity, encryption, larger media and topology evidence.

### Synthetic encrypted chat and native push

Run the [encrypted chat replica](../frontend/scripts/test-vetkeys-dm-replica.mjs) with `--prod --native-roster-burst` in a disposable checkout of the reviewed PROD source containing the native queue. Use that checkout's Candid bindings and the pinned local Motoko and PocketIC tools. If the fixture lives on a separate branch, copy it and its local supervisor into the reviewed checkout's `frontend/scripts` directory before running. The runner uses synthetic identities, a loopback replica and a reserved `.invalid` wake destination.

The burst provisions eight teams with 15 recipients each, submits two waves of encrypted team messages and retries one message per team. It checks retained-recipient delivery, club membership removal between enqueue and reservation, and private message handling. iOS and Android are fixture registration types. This measures the local messaging and native queue path through simulated acceptance. Physical-device storage and provider delivery require separate tests. Local drain timings do not establish OpenCloud throughput.

Run the same fixture with `--prod --native-mixed-burst` to add automatic event invitations and an event update per team. The fixture routes events through the actual event, club and notification canisters. It checks that an update retry produces no duplicate alert and that an event opt-out made after enqueue is applied before native reservation. A separate receipt for membership removal can still reach the removed member. Both modes run the reviewed checkout's native sender batches and drain budget with a stubbed Firebase transport. When the budget leaves pending alerts, the fixture advances the replica clock and checks that the canister backup timer emits a content-free wake. Compare local staging and drain balance deltas with care, since a mocked wake can credit a refund against a prior balance. The report also records final memory by service. Use provider bills and tested live limits to estimate operating cost and capacity.

`--prod --native-continuation-burst` repeats the mixed case with a deterministic worker clock and verifies immediate continuation. Apply the queue method and sender drain changes to the disposable PROD source checkout for this run. When the worker uses its budget, it releases its run lock before asking that queue for a content-free wake. The queue accepts only its commissioned worker. A queue on an older interface or an unavailable continuation leaves its work to the existing backup timer. An uncertain reservation or settlement stops that queue's drain without requesting another run from the worker.
