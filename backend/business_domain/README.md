# Business onboarding pilot

Isolated Motoko actor class with core v2.7.2. No global deployment or payment configuration is changed. From a disposable Node 24 project with motoko@5.12.0, @dfinity/pic@0.25.0 and @icp-sdk/core installed, run node test.cjs. The test compiles Wasm, checks Candid and uses a synthetic identity authority and local PocketIC.

## DEV integration

- Install only in an isolated test environment with constructor arguments (identity_access principal, dedicated mail verifier principal). Never point at a club canister or share the verifier key with a browser. Leave live false. Only controllers can configure preview sign-in principals. Reconfiguration invalidates outstanding challenges.
- Provision the reader through the existing identity_access approval process for read_member_admission. Confirm an eligible linked account with the caller present is returned. Missing registration, missing reader approval or a denied account fails closed. Do not weaken reader protections. Rehearse suspension, account moves and removal before release.
- Build the website with VITE_BUSINESS_DOMAIN_CANISTER_ID set to the reviewed DEV instance on its existing ICP host. Use /business/preview with approved test principals. /business checks is_live. No changes to legacy sponsor paths or the marketplace flag. This switch controls business onboarding only.
- A pilot owner requests delivery through support. After authenticating the request, a restricted operator can run deliverBusinessCode from delivery.mjs with the verifier actor and an approved mail adapter. Use a capture sink in DEV. Never send to an address supplied by the requester. The helper uses the canister-returned address. A retry replaces the challenge. Codes expire after 15 minutes with five attempts. Disable transport logging and apply operator rate limits. Contact control does not prove legal representation.
- An owner shares no credentials. Another adult opens the workspace and supplies their Ignite account ID privately. Verify the ID independently. Pending representatives see only basic invitation details. Managers can edit non-contact fields. Only the owner changes contact or grants access. This pilot permits one owned business per account, 12 grants per business and 250 businesses total.

## Before public activation

Keep disabled pending the approved reader grant, deployment manifest, origin and device checks, connected mail delivery, legal and organisation review, and full release tests. Account eligibility is checked on every workspace call. The actor does not independently certify age or terms acceptance. Integrate authoritative receipts, removal fencing, retention, ownership recovery, representative invite expiry, audit logging, abuse controls and approved private-field protection before handling real data. Contact and short-lived challenge values currently use private canister state in plaintext. No automatic emails, club permissions, sponsorship contracts or financial operations are created.

## Private sponsorships and club introductions

With live disabled, preview must include both the business representative and the recipient. A controller sets the reviewed club-domain principals with set_club_domains. Include every active group exactly once. Changing configuration invalidates open links. The website uses its existing configured directory groups. Keep the two sets aligned. During upgrade retain Wasm memory with the keep option. The local test upgrades the new module in place and rechecks receipts, link consumption and preview state.

The owner or manager records a private commitment or prospect, its amount in hundredths, renewal date and an optional internal campaign label. Do not enter personal details. Existing refers to an existing commercial relationship. A target club ID separately identifies an existing Ignite account. Club searches page through the public directory with a bounded pilot limit. Verify names and locations manually for aliases. Maximum 50 entries per company and 2,500 entries overall including archived rows.

After email verification, generate a seven-day link. Share manually only with an authorised adult who expects it. No automatic outreach. The browser strips the fragment and holds it in memory. Reopen the original link after a page reload. Replacing or cancelling a link disables the previous one. A new club starts registration from the invitation, completes the normal Free flow in a second tab, then returns to the original tab and refreshes before accepting. Neither registration nor opening the link implies consent. Matching requires the exact name ignoring case and outer spaces, the nominated ID when present, an active club in exactly one configured group and the current sign-in principal on its administrator list. Linked alternate principals require the directly listed identity. This is a pilot check, not legal authority verification.

The controller-only referral_report starts at offset zero and pages by 50. It excludes private financial details and link secrets. A new-registration credit requires the same accepting account to start before club creation, no previous link for that club and no current sponsor grant or ownership for the accepting account. It is a registration signal, not evidence of retention, payment or causal lift. Campaign codes are manually assigned. Portfolio archives preserve historical attribution. No sponsorship contract or membership is created.

Before public use, validate the complete shard inventory and authority revocations in DEV. Add production-grade duplicate resolution, abuse and capacity limits, retention and secret handling, evidence of authority, and a restricted reporting interface. Invitations and registration starts currently hold sensitive state in the pilot actor. Exercise only with synthetic data.

## Commercial phase 1 — preview only

Use approved synthetic preview identities at /business/preview. A club administrator creates a fixed-term, single-slot package for an active club. A controller reviews review_queue and calls review_package(id, revision, approve). Any edit returns to review. Only approved packages appear to preview buyers. A verified business owner reserves one package at its current revision. There is no entitlement write, subscription, plan credit or donation in this flow. The live onboarding switch does not enable package APIs for accounts outside the preview list.

Preview assumptions are AUD and a provisional 10% fee included in the displayed price, rounded half up to cents. The club share excludes processing fees and tax adjustments. No live funds. Never route these orders through legacy Supabase subscription checkout.

### DEV payment rehearsal

Install stripe@17.7.0 alongside the test dependencies. Run `node --test package-checkout.test.mjs` and `node test.cjs` here. The fixture signs local events using the SDK and substitutes provider reads and writes. PocketIC runs the business canister with synthetic club and identity services.

1. Keep preview restricted. Review or recreate legacy listings and orders without the new identity bindings before using them. Configure a dedicated signing principal with set_sandbox_worker. Construct a server-only actor using workerIdl from worker-idl.mjs and an authenticated agent targeting the DEV business canister.
2. Instantiate sandboxPayments from package-checkout.mjs with actor, Stripe constructor, key (test only), webhookSecret, fixed HTTPS returnUrl, unique lowercase namespace per deployment and accounts (operator-verified Map from club ID to Stripe connected test account ID). Keep secrets and session URLs out of logs.
3. Schedule sweep() on a trusted host and alert on returned failed IDs. Buyers reserve through the canister, then use Check payment status. Unissued reservations can expire after 15 minutes during processing. Investigate stuck Creating records against provider history before retrying manually. Open sessions require confirmed provider expiry. Released packages require fresh review.
4. Forward unmodified raw Connect test webhook body and Stripe-Signature to webhook(body, signature). Acknowledge after successful processing. Retry temporary failures. Monitor checkout session, charge refund and dispute events. Periodically reconcile even if events appear healthy.
5. Inspect settlement_log(offset) as controller. For a full test refund confirm revision and session with approve_test_refund(id, revision, session), then separately invoke refundApproved(id) as worker. Review partial returns, disputes and fee discrepancies manually.

No host, schedule, endpoint or credentials are provisioned here. Before any release rehearse with actual DEV accounts, verify upgrades and recovery, complete seller onboarding, dispute operations, financial reconciliation, delivery evidence, legal and fee approval and a separate live-mode review. Enabling onboarding alone cannot enable live payments.

### Running the hosted DEV adapter

Use a private Node 24 host with @icp-sdk/core@6.1.5 and stripe@17.7.0. Run node dev-worker.test.mjs locally first. Supply these through host secret management, never through VITE or source control.

- IGNITE_DEV_CANISTER — isolated IC-hosted DEV business canister ID, independently verify against deployment records. Never use production.
- IGNITE_DEV_IDENTITY_FILE — path to the restricted worker's read-only Ed25519KeyIdentity JSON file. Register only its public principal via set_sandbox_worker.
- IGNITE_DEV_STRIPE_KEY and IGNITE_DEV_CONNECT_SECRET — test secret key and matching Connect endpoint signing secret.
- IGNITE_DEV_ACCOUNTS — JSON object mapping verified synthetic club IDs to connected test account IDs.
- IGNITE_DEV_RETURN_URL — fixed HTTPS DEV website URL ending in /business/preview.

Run node dev-worker.mjs check. This checks provider readiness, disabled onboarding and worker queue access without issuing checkout sessions. It cannot validate the signing secret until an event arrives. Only after reviewing the synthetic queue run node dev-worker.mjs serve as a single instance. This immediately sweeps reservations and repeats every minute. Reverse proxy only POST /dev/connect over TLS to 127.0.0.1:8787 with rate limits, raw body forwarding, no request logging and a 256 KiB limit. No refund route is exposed. Stop the service and revoke the worker grant to suspend processing. Review outstanding sessions separately as stopping the worker does not cancel Stripe sessions.

### Existing Ignite Stripe platform

Run node connect-accounts.mjs only in the trusted production server context with the existing STRIPE_SECRET_KEY (prefer a restricted key with balance and Connect account read access) and IGNITE_CONNECT_ACCOUNTS, a reviewed JSON object mapping exact ICP club IDs to existing Stripe Connect account IDs. Do not export keys to the browser or development host. No new Stripe platform or DEV Stripe installation is needed for this check.

Compare each mapping against the verified club and its website stripe_connect_account_id. The website onboarding function writes platform=ignite and club_id to Stripe metadata. Historical website IDs may differ from ICP IDs. Exclude mismatches and shared destinations pending independent ownership review. Never match by club name. The command reads mode and account readiness, prints a count only on success and exits nonzero on any failure. It does not verify webhook delivery, payment settlement or bank ownership.

The isolated preview worker repeats the metadata check before session creation. It still rejects live credentials and sessions. Live connected account IDs cannot be used as synthetic test destinations. Keep production processing disabled pending a distinct release with a live order ledger, verified event routing and reconciliation. Existing member and subscription handlers do not settle ICP package orders.

### Private pilot reporting

Run node pilot-report.test.mjs and node test.cjs. On a trusted operator machine, use reportIdl with the existing controller agent and business canister. Never install a controller identity in a browser or payment worker. Example with synthetic inputs only:

```js
import { Actor } from "@icp-sdk/core/agent"
import { reportIdl, pilotReport } from "./pilot-report.mjs"
const actor = Actor.createActor(reportIdl, {agent, canisterId})
const report = await pilotReport(actor, {
  campaigns: ["pilot"],
  activeClubs: ["synthetic-one","synthetic-two"],
  totalCostCents: 20000n
})
console.dir(report)
```

Use an approved campaign code list. Unrecognised codes are grouped without displaying free text. Nominations count portfolio entries including archived prospects, not unique leads or delivered invitations. Accepted counts include existing clubs. Acquired means the canister attributed a newly created club to an independent recipient. Only count an acquired club as active after independent evidence of ongoing use. Suggested pilot rule: an authorised admin completes a core management action on two different days within 30 days of registration. Supply only qualifying club IDs. Missing evidence leaves activation and CAC unknown. Introducers count distinct businesses with active acquired clubs. Never sum distinct businesses across campaigns.

Supply actual full-cohort AUD marketing, verification, labour and onboarding costs in cents. A$100 to acquire a business plus A$50 onboarding per club for two active clubs implies A$100 per active club. This is a hypothesis. The report covers the entire ledger, without automatic spend import, retention instrumentation or campaign validation. Run while writes are idle as pages do not share a snapshot.

Sandbox totals use the last state per listing and revision. Paid fees exclude expired, refunded, disputed and review states. Returned amounts are cumulative per reservation. All figures are synthetic and exclude tax, processing charges and operating costs. Do not book them as revenue.

### Existing Sponsor Analytics page

Enable VITE_SPONSOR_PILOT_REPORT=true only for an internal ICP app build. The app administrator can open the Sponsorship pilot section at /admin/sponsor-analytics. To generate the aggregate JSON on the trusted machine, import pilotSnapshot from pilot-report.mjs and save its returned string with the same actor and options as pilotReport. For example, using node:fs/promises:

```js
await writeFile("pilot.json", await pilotSnapshot(actor, options), {mode: 0o600, flag: "wx"})
```

Transfer this aggregate file only to authorised operators. The panel reads the selected file in memory and never asks for signing keys. It excludes campaign labels and organisation identifiers. It is a manually supplied snapshot with no authenticity guarantee. The app's existing live sponsor engagement filters do not apply.
