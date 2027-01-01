# Dev marketplace placements

The Dev app (main) and website (dev) must use the same isolated business canister. The app build reads IGNITE_LIVE_BUSINESS_DOMAIN_CANISTER_ID. The website build reads VITE_BUSINESS_DOMAIN_CANISTER_ID and VITE_IGNITE_ENV=dev. Do not use the registration-only production canister or production payment worker. The standalone canister is outside the automatic OpenCloud app inventory. The production registration compiler's artifact pin stays unchanged.

## Activation checklist

1. Provision an isolated business canister with Dev identity access, authorised admission reads, Dev club domains, preview principals, mail verifier and sandbox worker. Verify deployment_status against the target identity and club principals before enabling the app. No canister ID means no new UI or reads.
2. A club administrator with an eligible plan opens Club Sponsors → Marketplace sponsorships, enters an AUD package and submits it. Check the title, term, deliverables, club eligibility and moderation status before the controller calls review_package(id, revision, true). Direct sponsorships are separate.
3. The controller reads brand_review_queue and independently verifies ownership, industry, name and suitability for community sport. Reject restricted categories and any name containing contact information, URLs or unsafe content. Pass the reviewed record unchanged to review_brand(record, true). Revoke with review_brand(record, false). The owner cannot self-approve.
4. In the authenticated Dev business workspace, reserve the package and use only the test worker. The public fictional demo never contacts this worker. No ad should be shown until the verified receipt matches the order, revision, session, gross and fee.
5. Check the manager and selected club Home as an eligible parent or club administrator within one refresh interval (60 seconds). The separate read-only placement comes from active_placements, with a text-only approved brand, weighted tier and expiry. No member, contact, external logo or tracking data is sent. Verify no ad on another club, class mode, a player-only account, or an ineligible subscription. Repeat after refund and dispute. Query failure hides the placement. Expiry starts at first payment and cannot be extended by replay or reconciliation.
6. Keep paid checkout closed until an actual hosted Dev rehearsal passes. Rehearse activation, reconciliation, expiry, chargebacks and branding removal before any promotion.

## Website club portal

In an ignite-dev website build, open /business/preview?portal=club as an admitted Dev tester with a club admin role. Business registration and mail are unnecessary for this flow. Preview access, account admission, adult confirmation and club authority remain required. Do not enable public registration on the Dev actor.

A “Club · ” title identifies a single club-delivered position. Review the description and reject any off-app listing that promises app exposure. Each position has independent review, price and checkout. Only the four existing tier names can create a paid ad. Check the club subscription on submission, review, reservation, checkout and active placement reads. A downgrade suppresses existing placements without extending the term. A previously issued checkout remains subject to Stripe expiry. Review downgraded listings before reopening sales.

Deploy the standalone actor before either client. The old placement query fails closed. Do not promote the clients to production until the separately pinned production canister has the corresponding changes, release review and upgrade rehearsal.

## Local checks

Run node test.cjs with Motoko 5.12, @dfinity/pic 0.25, @icp-sdk/core and Stripe installed. The fixture signs synthetic events locally. In frontend run npm run test:single -- src/components/sponsor/MarketplaceSponsors.test.tsx src/components/SponsorPresentations.characterization.test.tsx.

## Isolated Dev installation

The standalone OpenCloud mapping for environment ic is
`{"ignite_dev_business":"cxazs-kaaaa-aaac5-aaerq-cai"}`.
Preserve this mapping on upgrades. Never add this target to the 32 app canisters.
The initial compressed module SHA-256 was d4b77cbbb803f3ab9323efb7fbc1cf011399663d396d16a11fac69837efbce3d.
The initial verifier is anonymous (disabled), with no testers or sandbox worker.
Dev identity h5lly-yyaaa-aaac5-aadqq-cai locks the actor to preview and both
Dev clubs. Use website mode ignite-dev for the corresponding preview.

### Dev eligibility

Only the pinned preview actor may use the Dev exception to read_member_admission.
It must pass the active Dev commissioning and registry checks. It receives only
the subject it submitted, an active status, constant zero version and a scoped
account digest. No ordinary reader or alias lookup is granted. Keep the preview
controller and upgrade authority trusted. OpenCloud has no runtime module history
check here. Review changes to the actor before upgrades. Replacing the actor
requires a new reviewed pin. Never import these scoped IDs into production.

## Dev-only single-order rehearsal

The hosted run used the controller-provided expiring preview subject and a separate
temporary Ed25519 worker. IGNITE_DEV_REHEARSAL_WORKER is its public principal.
Keep that setting absent in normal builds. Only the exact isolated Dev identity,
actor, test club, single unverified business and Gold fixture in rehearsal() qualify.
The simulated approval never writes a verified contact or permanent brand approval.
It cannot be used for invitations. The normal website email gate remains in force.

The signed tester created the package and approved the fixture for review release,
then reserved it. The Dev-only command is node dev-rehearsal.mjs STAGE KEY_FILE,
using pay, dispute, restore and refund in order. The fixture sends no Stripe requests.
Refund simulates a provider-originated event. The real approval path is tested locally.
The fixture is single-use. Do not reset the ledger or reuse the session reference.
Remove the worker setting after the run and verify Worker required on a fresh read.

Observed hosted result on 26 Dec 2026: AUD 100.05 gross, 10.01 fee, one Gold
placement, duplicate ignored, hidden on dispute, restored with the original end
time, full reversal and no placement. The app component used local replay with
mocked role and plan. Time advancement for expiry was local only. This is test
data and must not be counted as revenue or proof of contact ownership.

## Owner signup rehearsal

Use the isolated actor and Dev portal only. Upgrade without reinstalling. Confirm
the relay and expiring preview subject are active via deployment_status and
can_enter. The worker must remain pinned to the Dev Supabase project. Publish
the sponsor preview route before updating the Dev email template. A false
mailConfigured status also covers expired preview access.

Use an approved adult tester and an inbox they control. Start a new profile from
the marketplace with utm_campaign=pilot and opt into campaign reporting. Confirm
the email fragment disappears and the same Internet Identity verifies the business.
The fallback code is the same challenge. Verify replay fails. Save a package price
ceiling, sport, region and objective, then check after a fresh sign-in. Confirm
a different owner cannot read or update the values.

Campaign tags are optional, untrusted marketing labels. For tagged signups
the saved business source takes precedence over manual referral tags. The
controller-only referral report counts new linked clubs, not retained users.
Reconcile against club activity before attributing acquisition costs. Do not
include real names, emails, contact codes or child data in reports.

### Invited sponsor trial

Only the pinned Dev actor with the Dev contact relay can open this window.
Set IGNITE_DEV_SPONSOR_END_NS to an absolute Unix nanosecond deadline within
seven days. Keep the separate club preview deadline unchanged. The existing
Dev tester manages up to ten single-use links via trial_manage. Share links
privately with consent. Revoke lost links. First use binds the identity and
the invited email must be verified before private nominations. Closing the
window blocks access but does not delete saved data. Review retained data
before reopening. No guest payment, club administration or invitation rights.

### Pending sponsorship request reminders (Dev only)

Delivery defaults to off. A verified sponsor owner can save consent in the Dev
payment desk. Consent is scoped to the current company revision. An edit can
require a new opt-in. The timer covers pending requests only. Reservation,
decline, withdrawal, disconnection and loss of brand approval stop eligibility.
No card is charged. A reserved checkout would need a separate recovery policy.

The canister checks every five minutes when both the existing Dev contact relay
and IGNITE_DEV_REQUEST_REMINDERS=1 are enabled on the pinned Dev canister.
There are two 24-hour windows, starting one day before the due instant and one
day after. Each window allows three attempts at least 15 minutes apart.
The scheduler processes one job per tick, with a maximum of 100 listings.
A successful response means provider acceptance. It does not prove inbox delivery.

The Dev contact function also requires IGNITE_DEV_REQUEST_REMINDERS=1 and
IGNITE_DEV_REMINDER_RECIPIENT matching the verified address. Leave both unset
for rehearsal. Only an opaque ticket goes to the relay. The relay resolves it
against the Dev canister and uses a stable provider key per request revision
and window. Disable the relay flag first to stop delivery. No production endpoint
is configured. Keep preview copy in sync before enabling any real delivery.

Run node test.cjs and TEST_REMINDER_CLOCK=1 node test.cjs from this directory
with the documented PocketIC dependencies. The clock build substitutes a failed
first delivery and a successful retry. Never deploy the instrumented build.
Run node --test dev-contact/contact.test.mjs for the mock provider suite.
