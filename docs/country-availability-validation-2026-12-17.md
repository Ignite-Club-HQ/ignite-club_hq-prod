# Country availability for new clubs

## What is prepared

New clubs register only through Internet Identity (already enforced by the
existing feature dispatcher and the DEV email database's `require_icp_new_club`
trigger). Country availability is separate from sign-in and data-placement
country settings. It applies only to creation of a **new club**.

- Country Availability is linked from `/admin`, at
  `/admin/country-availability`.
- The club backend stores ISO country/status overrides. Its default is
  Australia Available, every other ISO country Coming soon.
- Available, Pilot only, Coming soon and Unavailable can be changed at runtime.
  A specific account can be approved for a specific country for a pilot or an
  exception. Only governor/global app-admin can manage this; the backend checks
  that authority independently of the admin page.
- `register_club` validates the country's ISO code and checks availability/approval
  before and again after awaited placement work. Country and club are recorded
  together. No client pre-check can grant permission to create.
- Existing `create_club` callers remain compatible, registering in the original
  launch country, AU. This is still availability-checked, including when AU is
  closed, and the recorded country cannot be changed by its club admin.
  Old phone bundles cannot ask for another country: they need an updated store
  bundle for the new country-confirmation experience.
- `save_club_profile` cannot invent a new club, including with a stale club-admin
  grant. Recovery/import and deliberate governor moves retain their separate
  existing authorization, and are not treated as new registration.
- Club, association and Find-or-Create onboarding forms require country choice
  and confirmation. Device hints only prepopulate, never authorize. No new
  geolocation service or IP lookup was added.
- Closed countries show the agreed Australia-first message and a minimal adult
  interest form (email, optional name, country, optional account reference for
  an admin to match a pilot request). The interest list is held in the email
  database, as Paul approved. Its anonymous RPC can only submit validated
  inputs and returns no list data. App-admins can read/delete entries while
  signed in with email; secure-sign-in admin explains where that list is.
- Status and approval changes are audit-recorded with actor and timestamp.
  The complete audit persists; the screen reads the latest 200 per backend
  group and displays the newest 100.
- Admin country changes/approvals reach every currently registered club-domain
  group. Complete inventory is required; partial failures are reported, not
  treated as success. Status changes and approval/revocation repeats are safe.
  Newly provisioned groups must receive the current country policy/approvals
  before opening for registration (see release work below).

## Checks performed

- Pure backend policy tests: launch defaults, all four statuses, ISO validation,
  pilot/exception approval, platform authority, legacy AU checking.
- 91 focused UI/logic tests **in each sign-in mode**: country selection and explicit
  confirmation, travelling Australian chooses AU despite an NZ hint, country
  changes reset confirmation, opened country follows runtime config, pilot
  approval and refusal, failed settings stay closed, unavailable-country
  interest form, strict transport only admits the anonymous fixed-shape interest
  write; existing feature dispatch and share-link tests retained.
- Admin contract checks are included; generated-contract syntax checks passed.
- Real PocketIC 14.0.0 backend test, not a simulated frontend gate:
  `frontend/scripts/test-country-availability-replica.mjs`. Verified direct
  canister calls cannot create clubs in closed countries or self-approve;
  ordinary users cannot manage statuses/read private approvals/audit;
  app-admin status changes take effect; account/country-scoped pilot and
  exceptional approvals; revocation; legacy country immutability; update-path
  refusal for a club not created; membership survives closing a country.
- Old-to-new upgrade: compiled the parent of the initial country-feature commit
  (`d3bb9c4c3^`) and the candidate with moc 1.16.1, same packages and the
  pre-change stable baseline. Created an existing club, team invite link, child
  and guardian on the old code; upgraded to the candidate. All remained intact
  after upgrade and after closing AU. Further upgrade kept country settings,
  approvals, audit and membership intact. No historical migration was edited.
- Rendered preview using the actual country-step components and stylesheet:
  1280×1800 and 390×844, AU confirmation, NZ coming-soon copy, disabled create,
  interest completion using a network fixture. No horizontal overflow or page
  errors. This is presentation evidence, not signed-in end-to-end acceptance.
- Actual signed-out `/auth` still opens and shows Continue securely.
- Real DEV interest endpoint: invalid input rejected; valid submission saved;
  repeated case-insensitive email/country saved once; anonymous list read revealed
  nothing. Test row was verified then removed.
- Latest preview build checks passed.

## Deliberately unchanged

Existing club/member reads, travelling members, Internet Identity and email
sign-in, invitations and guardians do not consult country availability.
Public marketing pages are not geographically gated. Existing DEV refusal of
new email clubs stays intact. No PROD merge, hosting publish, canister upgrade,
store build, role grant to a real account, or existing member data write was
performed for this feature.

## Remaining acceptance and release work

1. Upgrade the actual DEV club-domain authorities with the new code using the
   existing environment-pinned, upgrade-only pipeline; do not reinstall them.
   Then check `/admin/country-availability` with an actual secure-sign-in admin
   and create a test club through the full signed-in web flow. The sandbox could
   not obtain a user-managed signed-in token.
2. Check actual iPhone/Android registration with the updated bundle. Existing
   bundles still use the legacy AU-only creation call; the new country picker
   requires a store update. Direct backend enforcement already covers both.
3. Before any PROD release, explicitly review/promote the two new interest-list
   SQL migrations and upgrade **every** receiving club-domain authority, keeping
   all existing state. Verify the PROD new-email-club guard and the real admin's
   role in each authority (DEV was queried; PROD was not). Initialize any newly
   commissioned group from the current country policy/approvals before opening.
   The admin's complete-group save path does not silently commission new groups.
4. Interest list is persisted and listed for email-mode admins. No notification
   emails or automated launch emails are wired. Replies/availability emails
   are a future owner action, not an automatic feature in this change.

## Security review scope

The interest RPC is deliberately callable by anonymous/authenticated users as a
SECURITY DEFINER entry point, with a fixed search path, bounded validated inputs,
constant success for duplicates and no data return. Its public-execution linter
warnings are intentional; changing it to SECURITY INVOKER without an insert-only
policy would break the form. The table uses RLS with app-admin-only reads/deletes.
Other pre-existing Supabase security findings were outside this request and were
not changed. No secret or member session is sent by the interest form.
